import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { DelayedError, Job, Worker } from 'bullmq';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { ReadinessService } from '../config/readiness.service';
import { TRIAGE_QUEUE_NAME, TriageJobData } from '../queue/queue.constants';
import { createTriageRedisConnection } from '../queue/queue.module';

/** DI token για τις ρυθμίσεις του worker (prefix override στα tests). */
export const TRIAGE_WORKER_OPTIONS = Symbol('TRIAGE_WORKER_OPTIONS');

/**
 * Πόσο αργότερα ξαναδοκιμάζεται ένα job που βρήκε αρύθμιστο instance.
 *
 * Ίσο με το TTL του readiness cache: μικρότερο θα ξαναρωτούσε πριν αλλάξει η
 * απάντηση, μεγαλύτερο θα κρατούσε την ουρά ακίνητη ενώ οι ρυθμίσεις έχουν
 * ήδη διορθωθεί.
 */
export const UNCONFIGURED_RETRY_DELAY_MS = 30_000;

/** Ό,τι εκτελείται για ένα triage job — η pipeline του T22. */
export type TriageJobHandler = (job: Job<TriageJobData>) => Promise<void>;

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
export class TriageProcessor
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TriageProcessor.name);
  private worker: Worker<TriageJobData, void> | null = null;
  private connection: Redis | null = null;
  private handler: TriageJobHandler | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: TriageWorkerConfig,
    @Inject(TRIAGE_WORKER_OPTIONS)
    private readonly options: TriageWorkerOptions,
    /**
     * Το gate του D18. `@Optional()` επειδή ο worker είναι **μεταφορά**: το
     * `ProcessingModule` σηκώνεται σκόπιμα χωρίς Mongo, Zoho και LLM (δες το
     * σχόλιο της κλάσης), ενώ ο `ReadinessService` τα χρειάζεται όλα. Στην
     * εφαρμογή έρχεται από το global `ReadinessModule`· εκεί που λείπει,
     * λείπει και η pipeline — ένας worker χωρίς stages δεν έχει τι να χαλάσει.
     */
    @Optional() private readonly readiness?: ReadinessService,
  ) {}

  /**
   * Ο worker ξεκινά στο `onApplicationBootstrap` και **όχι** στο
   * `onModuleInit`, γιατί η σειρά των δύο hooks είναι το μόνο πράγμα που
   * εγγυάται ότι δεν θα καταναλωθεί job πριν δηλωθεί η pipeline: το Nest
   * τρέχει τα `onModuleInit` με σειρά εξαρτήσεων (το `ProcessingModule` είναι
   * εξάρτηση του `PipelineModule`, άρα **πρώτο**), ενώ τα
   * `onApplicationBootstrap` τρέχουν αφού έχουν τελειώσει όλα τα
   * `onModuleInit`. Με τον worker στο `onModuleInit`, ένα job που περίμενε
   * ήδη στην ουρά θα καταναλωνόταν με μηδενική pipeline και θα σημειωνόταν
   * ολοκληρωμένο χωρίς να έχει γίνει τίποτα.
   */
  onApplicationBootstrap(): void {
    this.connection = createTriageRedisConnection(this.config);
    this.worker = new Worker<TriageJobData, void>(
      TRIAGE_QUEUE_NAME,
      // Arrow function, όχι `this.process` — κρατά το `this` και επιτρέπει
      // στα tests να κάνουν spy πάνω στο instance. Το `token` περνά μαζί: το
      // `moveToDelayed` του BullMQ το απαιτεί για να αποδείξει ότι το job
      // ανήκει σε αυτόν τον worker.
      (job, token) => this.process(job, token),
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
   * Ο handler ενός job: λογάρει την παραλαβή και παραδίδει στην pipeline.
   *
   * Χωρίς δηλωμένη pipeline μένει η συμπεριφορά του T15 (μόνο log) — αυτό
   * είναι η κατάσταση του σκελετού σε tests που σηκώνουν **μόνο** το
   * `ProcessingModule`, όχι κατάσταση της παραγωγής.
   *
   * Καμία σύλληψη σφάλματος: ό,τι πετάξει η pipeline ανεβαίνει στο BullMQ,
   * που κάνει retry με το `attempts`/`backoff` του T11 και τελικά σημειώνει
   * το job `failed` (`removeOnFail: false` — τίποτα δεν χάνεται σιωπηλά).
   */
  async process(job: Job<TriageJobData>, token?: string): Promise<void> {
    const { zohoMessageId } = job.data;

    this.log(zohoMessageId, 'triage job received', 'log', {
      jobId: job.id ?? 'unknown',
      attempt: job.attemptsMade + 1,
    });

    if (await this.isUnconfigured()) {
      await this.postpone(job, token);
      return;
    }

    await this.handler?.(job);
  }

  /**
   * Κατάσταση `UNCONFIGURED` (D18): ο worker **δεν σταματά** και το job **δεν
   * αποτυγχάνει** — επιστρέφει στην ουρά με καθυστέρηση.
   *
   * Γιατί όχι `throw`: μια αποτυχία θα μετρούσε προσπάθεια, θα εξαντλούσε τα
   * `attempts` του T11 και θα κατέληγε σε `failed` — δηλαδή ένα μήνυμα που
   * μπήκε στην ουρά **πριν** χαλάσει η ρύθμιση θα χανόταν για λόγο άσχετο με
   * το ίδιο. Γιατί όχι `worker.pause()`: ένας σταματημένος worker δεν
   * ξαναρχίζει μόνος του, και το D18 απαιτεί το gate να αίρεται χωρίς restart.
   *
   * Το `moveToDelayed` του BullMQ γράφει `skipAttempt`, οπότε το `attemptsMade`
   * μένει ανέγγιχτο· το `DelayedError` λέει στον worker «το job μετακινήθηκε,
   * μη το σημειώσεις ούτε completed ούτε failed».
   */
  private async postpone(
    job: Job<TriageJobData>,
    token?: string,
  ): Promise<never> {
    this.log(job.data.zohoMessageId, 'triage job postponed', 'debug', {
      jobId: job.id ?? 'unknown',
      delayMs: UNCONFIGURED_RETRY_DELAY_MS,
      reason: 'unconfigured',
    });

    await job.moveToDelayed(Date.now() + UNCONFIGURED_RETRY_DELAY_MS, token);
    throw new DelayedError();
  }

  /** Χωρίς gate (σκελετός του T15) τίποτα δεν εμποδίζει την κατανάλωση. */
  private async isUnconfigured(): Promise<boolean> {
    return this.readiness !== undefined && !(await this.readiness.isReady());
  }

  /**
   * Δηλώνει την pipeline που θα εκτελεί τα jobs.
   *
   * Ο worker είναι **μεταφορά**, όχι επιχειρησιακή λογική: δεν κάνει inject τα
   * stages, γιατί τότε το `ProcessingModule` θα κουβαλούσε Mongo, Zoho και LLM
   * μόνο και μόνο για να στηθεί ένας BullMQ consumer — και τα integration
   * tests του worker θα απαιτούσαν ολόκληρη την υποδομή για να ελέγξουν ένα
   * `Worker.close()`. Το `PipelineModule` (T22) δηλώνεται εδώ αντ' αυτού.
   *
   * Η δήλωση γίνεται στο `onModuleInit` της pipeline, δηλαδή **πριν** τρέξει
   * το `onApplicationBootstrap` αυτής της κλάσης που ξεκινά τον worker — δες
   * το σχόλιο εκεί.
   */
  setPipeline(handler: TriageJobHandler): void {
    this.handler = handler;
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
    level: 'log' | 'warn' | 'error' | 'debug',
    fields: Record<string, string | number> = {},
  ): void {
    const suffix = Object.entries(fields)
      .map(([key, value]) => ` ${key}=${String(value)}`)
      .join('');

    this.logger[level](`${event} zohoMessageId=${zohoMessageId}${suffix}`);
  }
}
