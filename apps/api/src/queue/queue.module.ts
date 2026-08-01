import {
  Inject,
  Injectable,
  Module,
  OnModuleDestroy,
  Provider,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis, { RedisOptions } from 'ioredis';
import { ConfigModule } from '../config/config.module';
import { AppConfigService } from '../config/app-config.service';
import {
  QUEUE_REDIS_CONNECTION,
  REPLAY_QUEUE,
  REPLAY_QUEUE_NAME,
  ReplayJobData,
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
  replayDefaultJobOptions,
  triageDefaultJobOptions,
} from './queue.constants';

/** Το υποσύνολο του `AppConfigService` που χρειάζεται η σύνδεση Redis. */
export type RedisConnectionConfig = Pick<
  AppConfigService,
  'redisHost' | 'redisPort' | 'redisPassword' | 'redisTls'
>;

/**
 * Φτιάχνει το shared `ioredis` connection που καταναλώνει το BullMQ.
 * Όλες οι τιμές έρχονται από `AppConfigService` — καμία hardcoded τιμή.
 * `maxRetriesPerRequest: null` είναι απαίτηση του BullMQ για connections
 * που χρησιμοποιούνται από `Queue`/`Worker` (βλ. τεκμηρίωση BullMQ).
 */
export function createTriageRedisConnection(
  config: RedisConnectionConfig,
  overrides: Partial<RedisOptions> = {},
): Redis {
  return new Redis({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword ? config.redisPassword : undefined,
    tls: config.redisTls ? {} : undefined,
    maxRetriesPerRequest: null,
    ...overrides,
  });
}

/**
 * Φτιάχνει το BullMQ `Queue` του triage pipeline πάνω στο δοσμένο
 * connection. Το `prefix` είναι προαιρετικό override — τα integration
 * tests το χρησιμοποιούν για να απομονώνουν τα keys τους στο Redis.
 */
export function createTriageQueue(
  connection: Redis,
  prefix?: string,
): Queue<TriageJobData> {
  return new Queue(TRIAGE_QUEUE_NAME, {
    connection,
    prefix,
    defaultJobOptions: triageDefaultJobOptions,
  });
}

/**
 * Το BullMQ `Queue` του replay lab (D34, T87) — **ξεχωριστή ουρά**, ίδιο
 * connection. Το κοινό connection είναι εντάξει: το `Queue` δεν κάνει blocking
 * εντολές (ο **worker** είναι που παίρνει δικό του, δες `ReplayProcessor`),
 * οπότε δύο queues πάνω σε ένα connection δεν ανταγωνίζονται.
 */
export function createReplayQueue(
  connection: Redis,
  prefix?: string,
): Queue<ReplayJobData> {
  return new Queue(REPLAY_QUEUE_NAME, {
    connection,
    prefix,
    defaultJobOptions: replayDefaultJobOptions,
  });
}

const redisConnectionProvider: Provider = {
  provide: QUEUE_REDIS_CONNECTION,
  inject: [AppConfigService],
  useFactory: (config: AppConfigService): Redis =>
    createTriageRedisConnection(config),
};

const triageQueueProvider: Provider = {
  provide: TRIAGE_QUEUE,
  inject: [QUEUE_REDIS_CONNECTION],
  useFactory: (connection: Redis): Queue<TriageJobData> =>
    createTriageQueue(connection),
};

const replayQueueProvider: Provider = {
  provide: REPLAY_QUEUE,
  inject: [QUEUE_REDIS_CONNECTION],
  useFactory: (connection: Redis): Queue<ReplayJobData> =>
    createReplayQueue(connection),
};

/**
 * Read-only μετρικές πάνω στο triage queue (καταναλώνεται από T24).
 * Καμία caching layer — κάθε κλήση διαβάζει live από το Redis.
 */
@Injectable()
export class TriageQueueMetrics {
  constructor(
    @Inject(TRIAGE_QUEUE) private readonly queue: Queue<TriageJobData>,
  ) {}

  /** Σύνολο jobs σε αναμονή, ενεργά ή καθυστερημένα — «βάθος» της ουράς. */
  async getQueueDepth(): Promise<number> {
    const counts = await this.queue.getJobCounts('wait', 'active', 'delayed');
    return (counts.wait ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
  }
}

/**
 * BullMQ queue module. Εκθέτει `TRIAGE_QUEUE` (producer/consumer, T15) και
 * `TriageQueueMetrics` (μετρικές, T24). Ο Worker/concurrency **δεν**
 * υλοποιείται εδώ — το BullMQ v5 ορίζει `concurrency` στο `Worker`, όχι
 * στο `Queue`. Το T15 πρέπει να διαβάσει `AppConfigService.queueConcurrency`
 * (ήδη υπαρκτό getter) και να το περάσει ως `concurrency` στο `new Worker()`.
 */
@Module({
  imports: [ConfigModule],
  providers: [
    redisConnectionProvider,
    triageQueueProvider,
    replayQueueProvider,
    TriageQueueMetrics,
  ],
  exports: [TRIAGE_QUEUE, REPLAY_QUEUE, TriageQueueMetrics],
})
export class QueueModule implements OnModuleDestroy {
  constructor(
    @Inject(QUEUE_REDIS_CONNECTION) private readonly connection: Redis,
    @Inject(TRIAGE_QUEUE) private readonly triageQueue: Queue<TriageJobData>,
    @Inject(REPLAY_QUEUE) private readonly replayQueue: Queue<ReplayJobData>,
  ) {}

  /**
   * Graceful shutdown (T24): κλείνει πρώτα το queue (ολοκληρώνει pending
   * εντολές στο Redis) και μετά το shared connection. Το `Queue.close()`
   * ΔΕΝ κλείνει μόνο του ένα connection που του δόθηκε έτοιμο («shared»
   * mode στο BullMQ) — γι' αυτό το `quit()` γίνεται ρητά εδώ.
   */
  async onModuleDestroy(): Promise<void> {
    await this.triageQueue.close();
    await this.replayQueue.close();
    await this.connection.quit();
  }
}
