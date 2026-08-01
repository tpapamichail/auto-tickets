import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { ConfigModule } from '../config/config.module';
import {
  QUEUE_REDIS_CONNECTION,
  REPLAY_QUEUE,
  REPLAY_QUEUE_NAME,
  ReplayJobData,
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from './queue.constants';
import {
  QueueModule,
  RedisConnectionConfig,
  TriageQueueMetrics,
  createTriageQueue,
  createTriageRedisConnection,
} from './queue.module';

// Μοναδικό prefix ανά test run — απομονώνει τα Redis keys από
// οποιαδήποτε άλλη δουλειά τρέχει πάνω στο ίδιο instance.
const TEST_PREFIX = `test-triage-${process.pid}-${Date.now()}`;

describe('createTriageRedisConnection', () => {
  it('χρησιμοποιεί τα στοιχεία σύνδεσης από το config και όχι hardcoded τιμές', () => {
    const configA: RedisConnectionConfig = {
      redisHost: 'redis-a.internal',
      redisPort: 11111,
      redisPassword: 'secret-a',
      redisTls: false,
    };
    const configB: RedisConnectionConfig = {
      redisHost: 'redis-b.internal',
      redisPort: 22222,
      redisPassword: '',
      redisTls: true,
    };

    // lazyConnect: true — δεν προσπαθεί πραγματική σύνδεση σε φανταστικά
    // hosts, οπότε το test μένει καθαρά περί του πώς χτίζονται τα options.
    const connectionA = createTriageRedisConnection(configA, {
      lazyConnect: true,
    });
    const connectionB = createTriageRedisConnection(configB, {
      lazyConnect: true,
    });

    expect(connectionA.options.host).toBe('redis-a.internal');
    expect(connectionA.options.port).toBe(11111);
    expect(connectionA.options.password).toBe('secret-a');
    expect(connectionA.options.tls).toBeUndefined();

    expect(connectionB.options.host).toBe('redis-b.internal');
    expect(connectionB.options.port).toBe(22222);
    expect(connectionB.options.password).toBeNull();
    expect(connectionB.options.tls).toEqual({});

    // Απαίτηση του BullMQ — πρέπει να είναι πάντα null, ανεξαρτήτως config.
    expect(connectionA.options.maxRetriesPerRequest).toBeNull();
    expect(connectionB.options.maxRetriesPerRequest).toBeNull();

    connectionA.disconnect();
    connectionB.disconnect();
  });
});

describe('QueueModule (integration — πραγματικό Redis)', () => {
  let moduleRef: TestingModule;
  let queue: Queue<TriageJobData>;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, QueueModule],
    })
      .overrideProvider(TRIAGE_QUEUE)
      .useFactory({
        // Ίδια σύνδεση (config-driven, μέσω ConfigModule/AppConfigService)
        // αλλά με μοναδικό prefix ώστε το test να μη μολύνει άλλα keys.
        factory: (connection: Redis) =>
          createTriageQueue(connection, TEST_PREFIX),
        inject: [QUEUE_REDIS_CONNECTION],
      })
      .compile();

    queue = moduleRef.get<Queue<TriageJobData>>(TRIAGE_QUEUE);
  }, 30_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    // Κλείνει το module (onModuleDestroy) — queue.close() + connection.quit().
    await moduleRef.close();
  }, 30_000);

  it('δύο add() με το ίδιο jobId παράγουν ένα μόνο job (dedup)', async () => {
    const jobId = `dedup-${Date.now()}`;
    const data: TriageJobData = { zohoMessageId: jobId };

    await queue.add(TRIAGE_QUEUE_NAME, data, { jobId });
    await queue.add(TRIAGE_QUEUE_NAME, data, { jobId });

    const allJobs = await queue.getJobs([
      'waiting',
      'delayed',
      'active',
      'completed',
      'failed',
    ]);
    const matching = allJobs.filter((job) => job.id === jobId);

    expect(matching).toHaveLength(1);
  });

  it('το TriageJobData του αποθηκευμένου job δεν έχει πεδίο για body/subject', async () => {
    const jobId = `shape-${Date.now()}`;
    const data: TriageJobData = { zohoMessageId: jobId };

    await queue.add(TRIAGE_QUEUE_NAME, data, { jobId });

    const job = await queue.getJob(jobId);
    expect(job).toBeDefined();
    expect(Object.keys(job!.data)).toEqual(['zohoMessageId']);

    // Compile-time εγγύηση: αν κάποιος προσθέσει π.χ. `subject`/`body` στο
    // TriageJobData, το keyof του δεν θα ισούται πλέον με τη literal ένωση
    // και η παρακάτω ανάθεση θα αποτύχει στο typecheck (ts-jest) — άρα το test
    // κοκκινίζει, όχι απλά «διακοσμητικό» runtime.
    //
    // Η ένωση απαριθμεί **ρητά** ό,τι επιτρέπεται να ταξιδέψει: το id και τα
    // flags δρομολόγησης του περάσματος (`forceFreshClassification`, D33/T83 —
    // boolean, χωρίς κανένα δεδομένο του μηνύματος). Κάθε νέο κλειδί πρέπει να
    // περάσει από εδώ συνειδητά· περιεχόμενο email δεν περνά ποτέ (T11).
    type OnlyJobRouting<T extends { zohoMessageId: string }> = keyof T extends
      'zohoMessageId' | 'forceFreshClassification'
      ? T
      : never;
    const typeAssertion: OnlyJobRouting<TriageJobData> = data;
    expect(typeAssertion.zohoMessageId).toBe(jobId);
  });

  /**
   * D34: το replay έχει **δική του** ουρά. Αν μοιραζόταν την `triage`, ένα
   * πείραμα 500 μηνυμάτων θα έμπαινε μπροστά από ζωντανά emails.
   */
  it('η ουρά του replay είναι ξεχωριστή και λέγεται "replay"', () => {
    const replayQueue = moduleRef.get<Queue<ReplayJobData>>(REPLAY_QUEUE);

    expect(replayQueue.name).toBe(REPLAY_QUEUE_NAME);
    expect(replayQueue.name).not.toBe(TRIAGE_QUEUE_NAME);
    expect(replayQueue).not.toBe(queue);
  });

  it('getQueueDepth() μετράει τα jobs σε αναμονή/ενεργά/καθυστερημένα', async () => {
    const metrics = moduleRef.get(TriageQueueMetrics);
    const before = await metrics.getQueueDepth();

    const jobId = `depth-${Date.now()}`;
    await queue.add(TRIAGE_QUEUE_NAME, { zohoMessageId: jobId }, { jobId });

    const after = await metrics.getQueueDepth();
    expect(after).toBe(before + 1);
  });
});
