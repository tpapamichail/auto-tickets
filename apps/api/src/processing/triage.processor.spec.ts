import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DelayedError, Job, Queue, QueueEvents } from 'bullmq';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { ConfigModule } from '../config/config.module';
import { ReadinessService } from '../config/readiness.service';
import { TRIAGE_QUEUE_NAME, TriageJobData } from '../queue/queue.constants';
import {
  createTriageQueue,
  createTriageRedisConnection,
} from '../queue/queue.module';
import { ProcessingModule } from './processing.module';
import {
  TRIAGE_WORKER_OPTIONS,
  TriageProcessor,
  TriageWorkerConfig,
  UNCONFIGURED_RETRY_DELAY_MS,
} from './triage.processor';

// Μοναδικό prefix ανά run — ο worker του test δεν αγγίζει ποτέ keys άλλου run.
const TEST_PREFIX = `test-processing-${process.pid}-${Date.now()}`;

function buildJob(zohoMessageId: string): Job<TriageJobData> {
  return {
    id: zohoMessageId,
    name: TRIAGE_QUEUE_NAME,
    data: { zohoMessageId },
    attemptsMade: 0,
    moveToDelayed: jest.fn(() => Promise.resolve()),
  } as unknown as Job<TriageJobData>;
}

/** Job με πιασμένο το `moveToDelayed`, για τον έλεγχο της αναβολής. */
function jobWithDelayCapture(zohoMessageId: string): {
  job: Job<TriageJobData>;
  moveToDelayed: jest.Mock<Promise<void>, [number, string | undefined]>;
} {
  const moveToDelayed = jest.fn<Promise<void>, [number, string | undefined]>(
    () => Promise.resolve(),
  );

  return {
    job: {
      ...(buildJob(zohoMessageId) as unknown as Record<string, unknown>),
      moveToDelayed,
    } as unknown as Job<TriageJobData>,
    moveToDelayed,
  };
}

/** Ο `ReadinessService` ως stub: μόνο το `isReady()` χρησιμοποιείται. */
function readinessStub(ready: boolean): ReadinessService {
  return {
    isReady: () => Promise.resolve(ready),
  } as unknown as ReadinessService;
}

const stubConfig: TriageWorkerConfig = {
  redisHost: '127.0.0.1',
  redisPort: 6380,
  redisPassword: '',
  redisTls: false,
  queueConcurrency: 3,
};

/**
 * Περιμένει το event του BullMQ για συγκεκριμένο jobId. Καμία σκέτη
 * `setTimeout` αναμονή — το test δεν εξαρτάται από ταχύτητα μηχανήματος.
 */
function waitForJobEvent(
  events: QueueEvents,
  event: 'completed' | 'failed' | 'delayed',
  jobId: string,
  timeoutMs = 15_000,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      events.off(event, listener);
      reject(new Error(`timeout περιμένοντας '${event}' για το job ${jobId}`));
    }, timeoutMs);

    const listener = (args: { jobId: string }): void => {
      if (args.jobId !== jobId) {
        return;
      }
      clearTimeout(timer);
      events.off(event, listener);
      resolve();
    };

    events.on(event, listener);
  });
}

describe('TriageProcessor — logging', () => {
  let processor: TriageProcessor;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    processor = new TriageProcessor(stubConfig, {});
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('γράφει τουλάχιστον μία γραμμή σε επίπεδο info όταν καταναλώνει job', async () => {
    await processor.process(buildJob('9876543210'));

    expect(logSpy).toHaveBeenCalled();
  });

  it('κάθε log line περιέχει το zohoMessageId ως correlation id', async () => {
    await processor.process(buildJob('9876543210'));

    for (const call of logSpy.mock.calls) {
      expect(JSON.stringify(call)).toContain('9876543210');
    }
  });

  it('δεν γράφει ποτέ περιεχόμενο του email στα logs', async () => {
    await processor.process(buildJob('9876543210'));

    // Αυστηρό σχήμα γραμμής: γεγονός + μόνο τα επιτρεπτά κλειδιά. Ό,τι
    // περιεχόμενο (θέμα, σώμα, headers) θα έσπαγε το match.
    for (const [line] of logSpy.mock.calls) {
      expect(String(line)).toMatch(
        /^triage job received zohoMessageId=\S+ jobId=\S+ attempt=\d+$/,
      );
    }
  });
});

describe('TriageProcessor — παράδοση στην pipeline', () => {
  let processor: TriageProcessor;

  beforeEach(() => {
    processor = new TriageProcessor(stubConfig, {});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('παραδίδει το job στην pipeline όταν έχει δηλωθεί', async () => {
    const handler = jest.fn<Promise<void>, [Job<TriageJobData>]>(() =>
      Promise.resolve(),
    );
    processor.setPipeline(handler);

    const job = buildJob('9876543210');
    await processor.process(job);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toBe(job);
  });

  it('αφήνει το σφάλμα της pipeline να ανέβει στο BullMQ', async () => {
    processor.setPipeline(() => Promise.reject(new Error('η pipeline έσπασε')));

    await expect(processor.process(buildJob('9876543210'))).rejects.toThrow(
      'η pipeline έσπασε',
    );
  });

  it('χωρίς δηλωμένη pipeline δεν κάνει τίποτα πέρα από το log', async () => {
    await expect(
      processor.process(buildJob('9876543210')),
    ).resolves.toBeUndefined();
  });
});

/**
 * Το gate του D18 στον worker. Ο κανόνας που κυβερνά κάθε γραμμή εδώ είναι
 * «τίποτα δεν πάει στα σκουπίδια»: ένα μήνυμα που μπήκε στην ουρά πριν χαλάσει
 * η ρύθμιση **δεν** επιτρέπεται να καταναλωθεί και να χαθεί, ούτε να μετρήσει
 * προσπάθειες μέχρι να γίνει `failed`.
 */
describe('TriageProcessor — κατάσταση UNCONFIGURED', () => {
  let handler: jest.Mock<Promise<void>, [Job<TriageJobData>]>;

  beforeEach(() => {
    handler = jest.fn<Promise<void>, [Job<TriageJobData>]>(() =>
      Promise.resolve(),
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('δεν παραδίδει το job στην pipeline όσο λείπουν ρυθμίσεις', async () => {
    const processor = new TriageProcessor(stubConfig, {}, readinessStub(false));
    processor.setPipeline(handler);

    await expect(processor.process(buildJob('1'), 'token-1')).rejects.toThrow(
      DelayedError,
    );

    expect(handler).not.toHaveBeenCalled();
  });

  it('ξαναβάζει το job στην ουρά με καθυστέρηση αντί να το αποτύχει', async () => {
    const processor = new TriageProcessor(stubConfig, {}, readinessStub(false));
    const { job, moveToDelayed } = jobWithDelayCapture('2');

    await expect(processor.process(job, 'token-2')).rejects.toBeInstanceOf(
      DelayedError,
    );

    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    const [timestamp, token] = moveToDelayed.mock.calls[0];
    expect(token).toBe('token-2');
    expect(timestamp).toBeGreaterThanOrEqual(
      Date.now() + UNCONFIGURED_RETRY_DELAY_MS - 1_000,
    );
  });

  it('δουλεύει κανονικά μόλις συμπληρωθούν οι ρυθμίσεις — χωρίς restart', async () => {
    let ready = false;
    const processor = new TriageProcessor(stubConfig, {}, {
      isReady: () => Promise.resolve(ready),
    } as unknown as ReadinessService);
    processor.setPipeline(handler);

    await expect(processor.process(buildJob('3'), 't')).rejects.toThrow(
      DelayedError,
    );

    ready = true;
    await processor.process(buildJob('3'), 't');

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('χωρίς gate (σκελετός του T15) καταναλώνει όπως πριν', async () => {
    const processor = new TriageProcessor(stubConfig, {});
    processor.setPipeline(handler);

    await processor.process(buildJob('4'), 't');

    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('TriageProcessor (integration — πραγματικό Redis)', () => {
  let moduleRef: TestingModule;
  let processor: TriageProcessor;
  let config: AppConfigService;
  let connection: Redis;
  let eventsConnection: Redis;
  let queue: Queue<TriageJobData>;
  let events: QueueEvents;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, ProcessingModule],
    })
      .overrideProvider(TRIAGE_WORKER_OPTIONS)
      .useValue({ prefix: TEST_PREFIX })
      .compile();

    await moduleRef.init();

    processor = moduleRef.get(TriageProcessor);
    config = moduleRef.get(AppConfigService);

    connection = createTriageRedisConnection(config);
    queue = createTriageQueue(connection, TEST_PREFIX);
    // Ξεχωριστό connection: το `QueueEvents` κάνει blocking `XREAD`. Επειδή
    // του δίνουμε έτοιμο instance, το BullMQ το θεωρεί «shared» και ΔΕΝ το
    // κλείνει μόνο του — το κλείνουμε ρητά στο afterAll, αλλιώς το jest
    // κρέμεται με ανοιχτό handle.
    eventsConnection = connection.duplicate();
    events = new QueueEvents(TRIAGE_QUEUE_NAME, {
      connection: eventsConnection,
      prefix: TEST_PREFIX,
    });
    await events.waitUntilReady();
  }, 30_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    // Πρώτα σταματά ο worker (module destroy) — μετά καθαρίζει η ουρά.
    // Το `obliterate` με ενεργό worker θα ήταν race.
    await moduleRef.close();
    await events.close();
    // `disconnect()` και όχι `quit()`: το QueueEvents αφήνει πίσω του ένα
    // blocking `XREAD`, και το `quit()` του ioredis μπαίνει στην ουρά *μετά*
    // από αυτό — το jest θα περίμενε ολόκληρο το blocking timeout.
    eventsConnection.disconnect();
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  }, 30_000);

  it('καταναλώνει από την ουρά triage με το concurrency του config', () => {
    const worker = processor.getWorker();

    expect(worker?.name).toBe(TRIAGE_QUEUE_NAME);
    expect(worker?.opts.concurrency).toBe(config.queueConcurrency);
  });

  it('job που ενθέτεται καταναλώνεται και ο handler καλείται μία φορά', async () => {
    const handled = jest.spyOn(processor, 'process');
    const jobId = `consume-${Date.now()}`;
    const completed = waitForJobEvent(events, 'completed', jobId);

    await queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: jobId },
      { jobId, attempts: 1 },
    );
    await completed;

    expect(handled).toHaveBeenCalledTimes(1);
    expect(handled.mock.calls[0][0].data).toEqual({ zohoMessageId: jobId });
  }, 20_000);

  it('exception στον handler σημειώνει το job failed, όχι completed', async () => {
    jest
      .spyOn(processor, 'process')
      .mockRejectedValue(new Error('σκόπιμη αποτυχία'));

    const jobId = `fail-${Date.now()}`;
    const failed = waitForJobEvent(events, 'failed', jobId);

    const job = await queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: jobId },
      { jobId, attempts: 1 },
    );
    await failed;

    const state = await job.getState();
    const stored = await queue.getJob(jobId);

    expect(state).toBe('failed');
    expect(stored?.failedReason).toContain('σκόπιμη αποτυχία');
  }, 20_000);
});

/**
 * Το acceptance του D18 πάνω σε **πραγματικό** Redis: ένα job που φτάνει σε
 * αρύθμιστο instance ξαναμπαίνει στην ουρά. Δεν αρκεί να το πει το unit test
 * με mock job — αυτό που μετράει είναι η κατάσταση του job μέσα στο Redis.
 */
describe('TriageProcessor — job σε αρύθμιστο instance (integration)', () => {
  const prefix = `${TEST_PREFIX}-unconfigured`;
  let moduleRef: TestingModule;
  let processor: TriageProcessor;
  let config: AppConfigService;
  let connection: Redis;
  let eventsConnection: Redis;
  let queue: Queue<TriageJobData>;
  let events: QueueEvents;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});

    // Το πραγματικό config: το τοπικό Redis θέλει τα credentials του `.env`.
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule],
    }).compile();
    config = moduleRef.get(AppConfigService);

    processor = new TriageProcessor(config, { prefix }, readinessStub(false));
    processor.setPipeline(() =>
      Promise.reject(new Error('η pipeline δεν έπρεπε να κληθεί')),
    );
    processor.onApplicationBootstrap();

    connection = createTriageRedisConnection(config);
    queue = createTriageQueue(connection, prefix);
    eventsConnection = connection.duplicate();
    events = new QueueEvents(TRIAGE_QUEUE_NAME, {
      connection: eventsConnection,
      prefix,
    });
    await events.waitUntilReady();
  }, 30_000);

  afterAll(async () => {
    await processor.onModuleDestroy();
    await moduleRef.close();
    await events.close();
    eventsConnection.disconnect();
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
    jest.restoreAllMocks();
  }, 30_000);

  it('ξαναμπαίνει στην ουρά ως delayed, δεν αποτυγχάνει και δεν χάνεται', async () => {
    const jobId = `unconfigured-${Date.now()}`;
    const delayed = waitForJobEvent(events, 'delayed', jobId);

    const job = await queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: jobId },
      { jobId, attempts: 1 },
    );
    await delayed;

    const stored = await queue.getJob(jobId);

    expect(await job.getState()).toBe('delayed');
    expect(stored).toBeDefined();
    expect(stored?.failedReason).toBeFalsy();
    // Η προσπάθεια **δεν** καταναλώθηκε: το μήνυμα δεν πλησίασε καθόλου προς
    // το `failed`, όσο κι αν μείνει αρύθμιστο το instance.
    expect(stored?.attemptsMade).toBe(0);
  }, 20_000);
});

describe('TriageProcessor — lifecycle', () => {
  it('κλείνει τον worker στο onModuleDestroy', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, ProcessingModule],
    })
      .overrideProvider(TRIAGE_WORKER_OPTIONS)
      .useValue({ prefix: `${TEST_PREFIX}-lifecycle` })
      .compile();

    await moduleRef.init();

    const processor = moduleRef.get(TriageProcessor);
    const worker = processor.getWorker();
    expect(worker?.isRunning()).toBe(true);

    // Το ίδιο ioredis instance που έφτιαξε ο processor — αν μείνει ανοιχτό,
    // το jest δεν τερματίζει ποτέ.
    const client = await worker!.client;
    // Το `quit()` του ioredis επιστρέφει μόλις απαντήσει το QUIT· το socket
    // κλείνει έναν κύκλο αργότερα. Περιμένουμε το `end` event — αν δεν έρθει
    // ποτέ, το test κάνει timeout αντί να περάσει με ανοιχτό handle.
    const disconnected = new Promise<void>((resolve) =>
      client.once('end', () => resolve()),
    );

    await moduleRef.close();
    await disconnected;

    expect(client.status).toBe('end');
    expect(processor.getWorker()).toBeNull();
  }, 30_000);
});
