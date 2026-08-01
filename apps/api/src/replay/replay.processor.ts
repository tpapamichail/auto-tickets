import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import Redis from 'ioredis';

import { AppConfigService } from '../config/app-config.service';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import type { ReplayCorpusEntry } from '../persistence/repositories/classification-audit.repository';
import { ReplayResultRepository } from '../persistence/repositories/replay-result.repository';
import type { InsertReplayOldDecision } from '../persistence/repositories/replay-result.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { ReplayCandidateSnapshot } from '../persistence/schemas/replay-run.schema';
import {
  REPLAY_QUEUE_CONCURRENCY,
  REPLAY_QUEUE_NAME,
} from '../queue/queue.constants';
import type { ReplayJobData } from '../queue/queue.constants';
import { createTriageRedisConnection } from '../queue/queue.module';
import { REPLAY_EXECUTOR } from './replay-executor.token';
import type { ReplayExecution, ReplayExecutor } from './replay-executor.token';

/** DI token για τις ρυθμίσεις του worker (prefix override στα tests). */
export const REPLAY_WORKER_OPTIONS = Symbol('REPLAY_WORKER_OPTIONS');

export interface ReplayWorkerOptions {
  /** Redis key prefix — κενό στην παραγωγή, μοναδικό στα integration tests. */
  prefix?: string;
}

/** Το υποσύνολο του config που χρειάζεται ο worker — **χωρίς** concurrency. */
export type ReplayWorkerConfig = Pick<
  AppConfigService,
  'redisHost' | 'redisPort' | 'redisPassword' | 'redisTls'
>;

/**
 * Ο κωδικός ενός μηνύματος που έσκασε **έξω** από το συμβόλαιο του executor
 * (δηλαδή πέταξε αντί να επιστρέψει). Κωδικός και όχι το μήνυμα του σφάλματος:
 * ένα `error.message` μπορεί να κουβαλά περιεχόμενο email (καθολικός κανόνας).
 */
export const REPLAY_EXECUTOR_ERROR = 'EXECUTOR_ERROR';

/**
 * Ο BullMQ worker του replay lab (D34, T87) — **δικός του**, δίπλα στον
 * triage worker και ποτέ μαζί του.
 *
 * Τρεις επιλογές που δεν είναι προφανείς:
 *
 * 1. **Δικό του Redis connection**, για τον ίδιο λόγο με τον `TriageProcessor`:
 *    το BullMQ διπλασιάζει το connection για blocking εντολές και το
 *    `Worker.close()` δεν κλείνει connection που του δόθηκε έτοιμο. Με κοινό
 *    connection, η σειρά καταστροφής των modules θα μπορούσε να το κλείσει
 *    πριν τερματίσει ο worker.
 * 2. **Concurrency 1 από σταθερά**, όχι από `queueConcurrency`. Δεν είναι
 *    ρύθμιση απόδοσης αλλά εγγύηση: ένα πείραμα τη φορά, και τα ζωντανά emails
 *    δεν περιμένουν ποτέ πίσω από replay (D34).
 * 3. **Ο worker δεν έχει gate `UNCONFIGURED` (D18).** Το gate προστατεύει την
 *    *αυτόματη* ροή, που θα κατανάλωνε emails με μισές ρυθμίσεις. Ένα replay
 *    run το ξεκινά άνθρωπος, τρέχει με το **δικό του** candidate snapshot και
 *    δεν αγγίζει ποτέ το Zoho — ένα λείπον folder id δεν έχει καμία σχέση με
 *    το αν το πείραμα μπορεί να τρέξει.
 *
 * **Καμία επανάληψη, κανένα resume** (D34, ρητά για τη v1): ένα run που κόπηκε
 * στη μέση (σκληρός τερματισμός) δεν ξαναπιάνεται από εκεί που έμεινε — ένα
 * νέο πείραμα το ξανατρέχει από την αρχή. Το graceful shutdown δεν το
 * προκαλεί: το `Worker.close()` περιμένει το ενεργό job, δηλαδή ολόκληρο τον
 * βρόχο. Αυτό που **άλλαξε** με το D35 (T92): το κομμένο run δεν μένει πια
 * `RUNNING` για πάντα μπλοκάροντας κάθε επόμενο πείραμα — ο
 * `ReplayReaperService` του κλείνει την προθεσμία, και ο βρόχος εδώ σταματά αν
 * τον προλάβει.
 */
@Injectable()
export class ReplayProcessor
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ReplayProcessor.name);
  private worker: Worker<ReplayJobData, void> | null = null;
  private connection: Redis | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: ReplayWorkerConfig,
    @Inject(REPLAY_WORKER_OPTIONS)
    private readonly options: ReplayWorkerOptions,
    private readonly runs: ReplayRunRepository,
    private readonly results: ReplayResultRepository,
    private readonly audits: ClassificationAuditRepository,
    @Inject(REPLAY_EXECUTOR) private readonly executor: ReplayExecutor,
  ) {}

  onApplicationBootstrap(): void {
    this.connection = createTriageRedisConnection(this.config);
    this.worker = new Worker<ReplayJobData, void>(
      REPLAY_QUEUE_NAME,
      // Arrow function, όχι `this.process` — κρατά το `this` και επιτρέπει στα
      // tests να κάνουν spy πάνω στο instance.
      (job) => this.process(job),
      {
        connection: this.connection,
        prefix: this.options.prefix,
        concurrency: REPLAY_QUEUE_CONCURRENCY,
      },
    );

    this.worker.on('failed', (job, error) => {
      this.logger.error(
        `replay job failed runId=${job?.data?.runId ?? 'unknown'} ` +
          `jobId=${job?.id ?? 'unknown'} error=${describe(error)}`,
      );
    });

    this.logger.log(
      `replay worker started queue=${REPLAY_QUEUE_NAME} ` +
        `concurrency=${REPLAY_QUEUE_CONCURRENCY}`,
    );
  }

  /**
   * Ο κύκλος ζωής ενός run.
   *
   * **Η μετάβαση είναι το κλείδωμα.** Το `markRunning` είναι conditional update
   * (`PENDING → RUNNING`) και όχι read-then-write: αν επιστρέψει `false`,
   * κάποιος άλλος πήρε το run (ή είναι ήδη τελειωμένο) και το job τελειώνει
   * **αθόρυβα** — δεν είναι σφάλμα, είναι ακριβώς ο λόγος που υπάρχει η
   * conditional μετάβαση.
   *
   * Το corpus ξαναδιαβάζεται εδώ από τα φίλτρα του **ίδιου** του run και όχι
   * από το payload του job: το `replay_runs` είναι η πηγή αλήθειας, και ένα
   * αντίγραφο 500 ids μέσα σε ένα Redis job θα μπορούσε να διαφωνήσει μαζί
   * του. Τίμημα, γραμμένο ρητά: μηνύματα που ταξινομήθηκαν **ανάμεσα** στη
   * δημιουργία και στην εκτέλεση μπαίνουν κι αυτά στο corpus, οπότε το
   * `processed` μπορεί να ξεπεράσει το `eligible` του preview. Οι μετρητές
   * μένουν ειλικρινείς — δείχνουν τι έγινε, όχι τι προβλέφθηκε.
   */
  async process(job: Job<ReplayJobData>): Promise<void> {
    const { runId } = job.data;

    if (!(await this.runs.markRunning(runId))) {
      this.logger.debug(
        `replay job αγνοήθηκε runId=${runId} — το run δεν είναι PENDING ` +
          '(κάποιος άλλος το πήρε ή έχει ήδη τελειώσει).',
      );
      return;
    }

    try {
      const run = await this.runs.findById(runId);
      if (run === null) {
        throw new Error(`Το run ${runId} δεν υπάρχει.`);
      }

      const corpus = await this.audits.selectReplayCorpus(run.filters);
      this.logger.log(
        `replay run ${runId} → RUNNING (eligible=${corpus.entries.length} ` +
          `ineligible=${corpus.ineligible} model=${run.candidateConfig.model})`,
      );

      // **Ένα-ένα, σειριακά**: η παραλληλία εδώ θα έστελνε ριπή αιτημάτων σε
      // πάροχο με rate limits, θα έκανε τη χρέωση απρόβλεπτη και θα ακύρωνε το
      // νόημα του concurrency 1 της ουράς.
      for (const entry of corpus.entries) {
        // **Ο reaper έχει την τελευταία λέξη** (D35, T92): αν έκλεισε το run
        // ενώ αυτός ο worker ζούσε ακόμη (αργούσε, δεν είχε πεθάνει), κάθε
        // επόμενη γραμμή θα γραφόταν σε νεκρό run και το `markDone` θα
        // αποτύγχανε σιωπηλά. Σταματάμε — με `warn`, ποτέ σιωπηλά.
        //
        // **Ανά μήνυμα**, όχι ανά N: ο έλεγχος είναι ένα `findById` με
        // projection ενός πεδίου (~1ms σε collection με δεκάδες documents)
        // δίπλα σε κλήση μοντέλου που κρατά δευτερόλεπτα — κάτω από 0,1% του
        // κύκλου, και στο cap των 500 μηνυμάτων 500 φθηνές αναγνώσεις. Το
        // εναλλακτικό «κάθε N μηνύματα» θα γλίτωνε αυτές τις αναγνώσεις και θα
        // χρέωνε έως N-1 πραγματικές κλήσεις στον πάροχο για ένα run που έχει
        // ήδη πεθάνει· η φθηνή πλευρά είναι προφανής.
        const status = await this.runs.findStatus(runId);
        if (status !== 'RUNNING') {
          this.logger.warn(
            `replay run ${runId} εγκαταλείπεται στη μέση: η κατάσταση είναι ` +
              `πια ${status ?? 'ανύπαρκτη'} (πιθανότατα το έκλεισε ο reaper — ` +
              'D35). Καμία άλλη εγγραφή, καμία μετάβαση: την κατάσταση την ' +
              'έχει γράψει ήδη όποιος το έκλεισε.',
          );
          return;
        }

        await this.runOne(runId, run.candidateConfig, entry);
      }

      await this.runs.markDone(runId);
      this.logger.log(`replay run ${runId} → DONE`);
    } catch (error) {
      // Το run **δεν** μένει ποτέ σιωπηλά `RUNNING`: γράφεται `FAILED` με την
      // αιτία, και μετά το σφάλμα ανεβαίνει ώστε το job να φανεί failed στο
      // BullMQ (`removeOnFail: false`). Χωρίς `attempts`, καμία επανάληψη.
      await this.runs.markFailed(runId, describe(error));
      this.logger.error(`replay run ${runId} → FAILED (${describe(error)})`);
      throw error;
    }
  }

  /**
   * Ένα μήνυμα: κλήση του executor, μία γραμμή στο `replay_results`, μετρητές.
   *
   * **Η αποτυχία ενός μηνύματος δεν σταματά το run** (D34): γίνεται γραμμή με
   * κωδικό σφάλματος και `failed++`. Ένα πείραμα που σταματά στο πρώτο
   * απρόσμενο αποτέλεσμα δεν είναι πείραμα.
   *
   * Ο γραφέας του `replay_results` είναι **ένας**, εδώ: ο executor επιστρέφει
   * δεδομένα. Αν έγραφε κι εκείνος, η γραμμή του σφάλματος (που τη γνωρίζει
   * μόνο αυτό το `catch`) θα ήταν δεύτερη διαδρομή εγγραφής με άλλα
   * αναλλοίωτα.
   */
  private async runOne(
    runId: string,
    candidateConfig: ReplayCandidateSnapshot,
    entry: ReplayCorpusEntry,
  ): Promise<void> {
    let execution: ReplayExecution;

    try {
      execution = await this.executor.execute({
        runId,
        entry,
        candidateConfig,
      });
    } catch (error) {
      // Κωδικός, ποτέ το `message`: μπορεί να κουβαλά περιεχόμενο του email.
      this.logger.warn(
        `replay message failed runId=${runId} ` +
          `zohoMessageId=${entry.zohoMessageId} error=${describe(error)}`,
      );
      execution = {
        newDecision: null,
        changed: false,
        changedFields: [],
        usage: null,
        error: REPLAY_EXECUTOR_ERROR,
      };
    }

    await this.results.insert({
      runId,
      auditId: entry.auditId,
      zohoMessageId: entry.zohoMessageId,
      oldDecision: {
        // Το `parsedResult` του audit είναι `Mixed` — ό,τι κι αν γράφτηκε τότε
        // αντιγράφεται εδώ **όπως είναι**. Κανένα zod: το `replay_results`
        // καταγράφει τι αποφασίστηκε, δεν το ξανακρίνει· μια ταξινόμηση παλιάς
        // μορφής είναι ακριβώς η πληροφορία που ψάχνει το πείραμα.
        classification:
          entry.classification as InsertReplayOldDecision['classification'],
        status: entry.status,
        decisionPath: entry.decisionPath,
      },
      newDecision: execution.newDecision,
      changed: execution.changed,
      changedFields: execution.changedFields,
      usage: execution.usage,
      ...(execution.error !== undefined ? { error: execution.error } : {}),
    });

    await this.runs.incrementCounters(runId, {
      processed: 1,
      changed: execution.changed ? 1 : 0,
      // `SCHEMA_MISMATCH`, breaker ανοιχτός ή σφάλμα του ίδιου του executor:
      // και τα τρία είναι «το πείραμα δεν έβγαλε κρίση εδώ».
      failed: execution.error !== undefined ? 1 : 0,
    });
  }

  /** Το τρέχον `Worker` — `null` πριν το bootstrap και μετά το destroy. */
  getWorker(): Worker<ReplayJobData, void> | null {
    return this.worker;
  }

  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    const connection = this.connection;
    this.worker = null;
    this.connection = null;

    await worker?.close();
    await connection?.quit();
  }
}

/**
 * Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά περιεχόμενο email ή
 * connection string. Το `name` είναι κωδικός, και αρκεί για διάγνωση.
 */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
