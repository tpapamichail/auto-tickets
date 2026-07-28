import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Job, Queue, QueueEvents } from 'bullmq';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { ConfigModule } from '../config/config.module';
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
} from './triage.processor';

// Μοναδικό prefix ανά run — ο worker του test δεν αγγίζει ποτέ keys άλλου run.
const TEST_PREFIX = `test-processing-${process.pid}-${Date.now()}`;

function buildJob(zohoMessageId: string): Job<TriageJobData> {
  return {
    id: zohoMessageId,
    name: TRIAGE_QUEUE_NAME,
    data: { zohoMessageId },
    attemptsMade: 0,
  } as unknown as Job<TriageJobData>;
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
  event: 'completed' | 'failed',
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
