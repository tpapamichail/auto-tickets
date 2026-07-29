import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Job, Queue } from 'bullmq';
import Redis from 'ioredis';

import { AppConfigService } from '../config/app-config.service';
import { ConfigModule } from '../config/config.module';
import { ProcessingModule } from '../processing/processing.module';
import { TRIAGE_QUEUE_NAME, TriageJobData } from '../queue/queue.constants';
import {
  createTriageQueue,
  createTriageRedisConnection,
} from '../queue/queue.module';
import {
  TRIAGE_WORKER_OPTIONS,
  TriageProcessor,
} from '../processing/triage.processor';

// Μοναδικό prefix ανά run — το test δεν αγγίζει ποτέ πραγματικά jobs.
const TEST_PREFIX = `test-shutdown-${process.pid}-${Date.now()}`;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Το «SIGTERM με 2 jobs σε εξέλιξη» του T24.
 *
 * **Δεν στέλνουμε πραγματικό σήμα.** Ένα `process.kill(process.pid, 'SIGTERM')`
 * θα σκότωνε τον ίδιο τον test runner. Καλούμε αντ' αυτού το `app.close()` —
 * που είναι ακριβώς ό,τι εκτελεί ο shutdown hook του Nest όταν φτάνει το
 * SIGTERM (`enableShutdownHooks()` → `app.close()` → `onModuleDestroy` →
 * `worker.close()`). Ό,τι αποδεικνύεται εδώ ισχύει και για το πραγματικό σήμα.
 *
 * **Γιατί δεν είναι flaky:** κανένας handler δεν τελειώνει από μόνος του. Τα
 * jobs μπλοκάρουν σε ένα ρητό gate μέχρι το test να το ανοίξει, και το gate
 * ανοίγει **μόνο αφού** έχει ήδη ξεκινήσει το `close()`. Η σειρά των γεγονότων
 * είναι επιβεβλημένη από τη δομή του test, όχι από χρονισμούς — το μόνο
 * `sleep` υπάρχει για να μπει το `close()` στη φάση αναμονής και δεν αποτελεί
 * προϋπόθεση για καμία assertion.
 */
describe('Graceful shutdown (integration — πραγματικό Redis)', () => {
  let moduleRef: TestingModule;
  let app: INestApplication;
  let processor: TriageProcessor;
  let connection: Redis;
  let queue: Queue<TriageJobData>;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, ProcessingModule],
    })
      .overrideProvider(TRIAGE_WORKER_OPTIONS)
      .useValue({ prefix: TEST_PREFIX })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();

    processor = app.get(TriageProcessor);
    const config = app.get(AppConfigService);

    connection = createTriageRedisConnection(config);
    queue = createTriageQueue(connection, TEST_PREFIX);
  }, 30_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  }, 30_000);

  it('με δύο jobs σε εξέλιξη, το shutdown περιμένει να ολοκληρωθούν και τα δύο', async () => {
    const events: string[] = [];
    const gate = deferred();
    const started = [deferred(), deferred()];
    let startedCount = 0;

    jest
      .spyOn(processor, 'process')
      .mockImplementation(async (job: Job<TriageJobData>): Promise<void> => {
        started[startedCount++]?.resolve();
        await gate.promise;
        events.push(`τέλος:${job.data.zohoMessageId}`);
      });

    await queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'job-a' },
      { jobId: 'job-a', attempts: 1 },
    );
    await queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'job-b' },
      { jobId: 'job-b', attempts: 1 },
    );

    // Και τα δύο jobs βρίσκονται τώρα μέσα στον handler, μπλοκαρισμένα.
    await Promise.all(started.map((signal) => signal.promise));

    events.push('έναρξη κλεισίματος');
    const closing = app.close().then(() => {
      events.push('κλείσιμο');
    });

    // Χρόνος στο close() να φτάσει στο `worker.close()` και να μπει σε αναμονή.
    await sleep(150);
    expect(events).toEqual(['έναρξη κλεισίματος']);

    gate.resolve();
    await closing;

    // Και τα δύο jobs τελείωσαν ΑΦΟΥ ξεκίνησε το κλείσιμο και ΠΡΙΝ αυτό
    // ολοκληρωθεί — δηλαδή το shutdown τα περίμενε.
    expect(events[0]).toBe('έναρξη κλεισίματος');
    expect(events[3]).toBe('κλείσιμο');
    expect(events.slice(1, 3).sort()).toEqual(['τέλος:job-a', 'τέλος:job-b']);
  }, 30_000);

  it('και τα δύο jobs είναι σημειωμένα completed στο Redis μετά το shutdown', async () => {
    const jobA = await queue.getJob('job-a');
    const jobB = await queue.getJob('job-b');

    expect(await jobA?.getState()).toBe('completed');
    expect(await jobB?.getState()).toBe('completed');
  }, 30_000);

  it('μετά το shutdown ο worker έχει κλείσει και δεν καταναλώνει άλλα jobs', () => {
    expect(processor.getWorker()).toBeNull();
  });
});
