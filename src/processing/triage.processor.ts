import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { TRIAGE_QUEUE_NAME, TriageJobData } from '../queue/queue.constants';
import { createTriageRedisConnection } from '../queue/queue.module';

/** DI token για τις ρυθμίσεις του worker (prefix override στα tests). */
export const TRIAGE_WORKER_OPTIONS = Symbol('TRIAGE_WORKER_OPTIONS');

export interface TriageWorkerOptions {
  /**
   * Redis key prefix. Στην παραγωγή μένει κενό (default `bull` του BullMQ)·
   * τα integration tests βάζουν μοναδικό prefix ανά run ώστε να μην αγγίζουν
   * ποτέ πραγματικά jobs.
   */
  prefix?: string;
}

/** Το υποσύνολο του config που χρειάζεται ο worker. */
export type TriageWorkerConfig = Pick<
  AppConfigService,
  'redisHost' | 'redisPort' | 'redisPassword' | 'redisTls' | 'queueConcurrency'
>;

/**
 * BullMQ worker του triage queue.
 *
 * **Σκελετός (T15)**: καταναλώνει jobs και δεν κάνει τίποτα άλλο πέρα από ένα
 * log line. Η pipeline (`fetchContent → … → finalize`) καλείται από εδώ στο
 * T22 — η υπογραφή του `process()` δεν αλλάζει.
 *
 * Δύο σχεδιαστικές επιλογές που δεν είναι προφανείς:
 *
 * 1. **Δικό του Redis connection.** Δεν καταναλώνει το `QUEUE_REDIS_CONNECTION`
 *    του `QueueModule`: το BullMQ διπλασιάζει ούτως ή άλλως το connection για
 *    blocking εντολές, και το `Worker.close()` δεν κλείνει ένα connection που
 *    του δόθηκε έτοιμο. Αν το μοιραζόμασταν, η σειρά καταστροφής των modules
 *    θα μπορούσε να το κλείσει *πριν* τερματίσει ο worker, αφήνοντας jobs
 *    μισοτελειωμένα. Εδώ ο κύκλος ζωής είναι όλος σε ένα σημείο.
 * 2. **Καμία απόπειρα σύλληψης σφαλμάτων στον handler.** Ό,τι πεταχτεί
 *    ανεβαίνει στο BullMQ, που κάνει retry με το `attempts`/`backoff` του
 *    T11 και τελικά σημειώνει το job `failed` (`removeOnFail: false` — δεν
 *    χάνεται ποτέ τίποτα σιωπηλά).
 */
@Injectable()
export class TriageProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TriageProcessor.name);
  private worker: Worker<TriageJobData, void> | null = null;
  private connection: Redis | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: TriageWorkerConfig,
    @Inject(TRIAGE_WORKER_OPTIONS)
    private readonly options: TriageWorkerOptions,
  ) {}

  onModuleInit(): void {
    this.connection = createTriageRedisConnection(this.config);
    this.worker = new Worker<TriageJobData, void>(
      TRIAGE_QUEUE_NAME,
      // Arrow function, όχι `this.process` — κρατά το `this` και επιτρέπει
      // στα tests να κάνουν spy πάνω στο instance.
      (job) => this.process(job),
      {
        connection: this.connection,
        prefix: this.options.prefix,
        concurrency: this.config.queueConcurrency,
      },
    );

    this.worker.on('failed', (job, error) => {
      this.log(
        job?.data?.zohoMessageId ?? 'unknown',
        'triage job failed',
        'error',
        {
          jobId: job?.id ?? 'unknown',
          attemptsMade: job?.attemptsMade ?? 0,
          // Μόνο το μήνυμα του σφάλματος — ποτέ το περιεχόμενο του email.
          error: error.message,
        },
      );
    });

    // Μοναδική γραμμή εκτός job context — το `-` κρατά το σχήμα του
    // correlation id σταθερό ώστε τα logs να παραμένουν parseable.
    this.log('-', 'triage worker started', 'log', {
      queue: TRIAGE_QUEUE_NAME,
      concurrency: this.config.queueConcurrency,
    });
  }

  /**
   * Ο handler ενός job. **No-op** μέχρι το T22: κανένα stage, καμία κλήση σε
   * Zoho ή LLM. Το `TriageJobData` φέρνει μόνο το id (T11) — το περιεχόμενο
   * το φέρνει το `fetchContent` stage όταν προστεθεί.
   */
  process(job: Job<TriageJobData>): Promise<void> {
    const { zohoMessageId } = job.data;

    this.log(zohoMessageId, 'triage job received', 'log', {
      jobId: job.id ?? 'unknown',
      attempt: job.attemptsMade + 1,
    });

    return Promise.resolve();
  }

  /** Το τρέχον `Worker` instance — `null` πριν το init και μετά το destroy. */
  getWorker(): Worker<TriageJobData, void> | null {
    return this.worker;
  }

  /**
   * Graceful shutdown: πρώτα ο worker (αφήνει τα ενεργά jobs να τελειώσουν),
   * μετά το connection. Χωρίς αυτό το jest κρατά ανοιχτά handles και δεν
   * τερματίζει ποτέ.
   */
  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    const connection = this.connection;
    this.worker = null;
    this.connection = null;

    await worker?.close();
    await connection?.quit();
  }

  /**
   * **Το μοναδικό σημείο εξόδου για logs αυτού του module.** Το
   * `zohoMessageId` μπαίνει δομικά σε κάθε γραμμή — δεν εξαρτάται από το να
   * το θυμηθεί ο επόμενος που θα προσθέσει log (ARCHITECTURE.md: «κάθε log
   * line φέρει `zohoMessageId` ως correlation id»).
   */
  private log(
    zohoMessageId: string,
    event: string,
    level: 'log' | 'warn' | 'error',
    fields: Record<string, string | number> = {},
  ): void {
    const suffix = Object.entries(fields)
      .map(([key, value]) => ` ${key}=${String(value)}`)
      .join('');

    this.logger[level](`${event} zohoMessageId=${zohoMessageId}${suffix}`);
  }
}
