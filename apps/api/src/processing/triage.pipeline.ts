import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { SettingsService } from '../config/settings.service';
import { MetricsService } from '../metrics/metrics.service';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import {
  ProcessedMessage,
  ProcessedMessageStatus,
} from '../persistence/schemas/processed-message.schema';
import { MailMessageSummary, PipelineContext } from './pipeline.types';
import { ActStage } from './stages/act.stage';
import { DecisionOutcome } from './stages/decide.stage';
import { FetchContentStage } from './stages/fetch-content.stage';
import { FinalizeStage } from './stages/finalize.stage';
import { LlmStage } from './stages/llm.stage';
import { NormalizeStage } from './stages/normalize.stage';
import { RuleStage } from './stages/rule.stage';
import { TriageProcessor } from './triage.processor';

/**
 * Τα ονόματα των σταδίων, όπως εμφανίζονται στη μετρική `triage_failures_total`
 * και στο `lastError`. Closed list: ένα λάθος πληκτρολόγησης θα διχοτομούσε
 * μια μετρική σε δύο σειρές που δεν αθροίζονται ποτέ.
 */
export const PIPELINE_STAGES = [
  'fetchContent',
  'normalize',
  'rules',
  'llm',
  'act',
  'finalize',
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** Σφάλμα σταδίου — κρατά **ποιο** στάδιο έσπασε, χωρίς να χάσει την αιτία. */
class StageError extends Error {
  constructor(
    readonly stage: PipelineStage,
    readonly cause: unknown,
  ) {
    super(`stage ${stage} απέτυχε`);
    this.name = 'StageError';
  }
}

/**
 * Η pipeline: `fetchContent → normalize → redact → ruleEngine →
 * [llmClassifier] → decide → act → finalize`.
 *
 * **Πού ζει η ορχήστρωση και γιατί όχι στον worker.** Ο `TriageProcessor`
 * (T15) είναι ο BullMQ consumer — κύκλος ζωής, connection, retries. Αν έκανε
 * inject τα stages, το `ProcessingModule` θα έπρεπε να φορτώνει Mongo, Zoho και
 * LLM για να στηθεί ένας consumer, και κάθε test του worker θα ζητούσε
 * ολόκληρη την υποδομή. Εδώ η εξάρτηση είναι αντίστροφη: η pipeline ξέρει τον
 * worker και δηλώνεται σε αυτόν.
 *
 * **Διαχείριση σφαλμάτων.** Ό,τι σκάσει σε οποιοδήποτε στάδιο γίνεται
 * `NEEDS_REVIEW` στη Mongo — όχι `FAILED`, γιατί `FAILED` σημαίνει «το
 * σύστημα τα παράτησε» και μπαίνει μόνο μετά την εξάντληση των retries (T14).
 * Το σφάλμα **ξαναπετιέται**: το BullMQ πρέπει να μετρήσει την προσπάθεια και
 * να ξαναδοκιμάσει· μια επιτυχημένη επανάληψη θα ξαναγράψει το σωστό τελικό
 * status πάνω από το `NEEDS_REVIEW`. Καμία περίπτωση δεν καταλήγει σε `SKIP`:
 * σιωπηλή απόρριψη δεν υπάρχει σε αυτό το σύστημα.
 *
 * **Η επανάληψη δεν είναι αθώα, και το παραπάνω δεν το εγγυάται μόνο του.**
 * Πραγματικό περιστατικό: το `act` απέτυχε με HTTP 422, το μήνυμα γράφτηκε
 * `NEEDS_REVIEW`, και η δεύτερη προσπάθεια —που ξαναρώτησε το μοντέλο— πήρε
 * την αντίθετη απάντηση με την ίδια βεβαιότητα και το έγραψε `SKIPPED` από
 * πάνω. Δύο ανεξάρτητα δίχτυα κρατούν πλέον τον κανόνα, ώστε το ένα να πιάνει
 * ό,τι ξεφύγει από το άλλο:
 *
 * 1. `LlmStage` — η ταξινόμηση γίνεται **μία φορά ανά μήνυμα**: η επανάληψη
 *    ξαναδιαβάζει την κρίση από το `classification_audit` αντί να ξαναρωτήσει.
 * 2. `ProcessedMessageRepository.markStatus` — το `SKIPPED` γράφεται **μόνο**
 *    πάνω σε `CLAIMED`, με ατομικό φίλτρο στη Mongo· και το `FinalizeStage`
 *    δεν μετακινεί email του οποίου το status δεν γράφτηκε.
 *
 * **Και ένα τρίτο, που δρα νωρίτερα** (D36, T95): τα δύο παραπάνω απορρίπτουν
 * την αργοπορημένη απόφαση — ο έλεγχος του {@link TriagePipeline.abandoned}
 * φροντίζει να μην παραχθεί καν. Αν κάποιος έκλεισε το μήνυμα ενώ ο worker
 * έτρεχε (claim reaper, ή `dismiss` του χειριστή), η pipeline σταματά πριν
 * από την επόμενη χρεώσιμη ή εξωτερική κλήση, με `warn` και ομαλή έξοδο.
 */
@Injectable()
export class TriagePipeline implements OnModuleInit {
  private readonly logger = new Logger(TriagePipeline.name);

  constructor(
    private readonly processor: TriageProcessor,
    private readonly processedMessages: ProcessedMessageRepository,
    private readonly fetchContent: FetchContentStage,
    private readonly normalize: NormalizeStage,
    private readonly rules: RuleStage,
    private readonly llm: LlmStage,
    private readonly act: ActStage,
    private readonly finalize: FinalizeStage,
    private readonly metrics: MetricsService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.processor.setPipeline((job) =>
      // Το `forceFreshClassification` είναι το **μόνο** πεδίο του payload πέρα
      // από το id (D33/T83) — μπαίνει μόνο όταν το job το ζήτησε ρητά.
      this.run(job.data.zohoMessageId, job.data.forceFreshClassification),
    );
  }

  /**
   * Το `forceFreshClassification` ταξιδεύει από το payload του job ως το llm
   * stage: μόνο το rerun του χειριστή (D33) το θέτει, και μόνο για το δικό του
   * πέρασμα.
   */
  async run(
    zohoMessageId: string,
    forceFreshClassification?: boolean,
  ): Promise<void> {
    // Το job κουβαλά **μόνο** το id (T11): τα μεταδεδομένα του μηνύματος
    // έρχονται από την εγγραφή του claim, όχι από δεύτερη κλήση στο Zoho.
    const record = await this.processedMessages.findByMessageId(zohoMessageId);

    if (record === null) {
      // Δεν υπάρχει εγγραφή, άρα δεν υπάρχει πού να γραφτεί status. Το
      // σφάλμα ανεβαίνει ώστε το job να μείνει ορατό ως failed.
      throw new Error(
        `Δεν βρέθηκε εγγραφή claim για το μήνυμα ${zohoMessageId} — ` +
          'το job δεν μπορεί να επεξεργαστεί.',
      );
    }

    // **Ένα** immutable snapshot για ολόκληρο το job (D17, T30). Οι ρυθμίσεις
    // αλλάζουν πλέον runtime· χωρίς αυτό, ένα μήνυμα θα μπορούσε να περάσει το
    // `llm` stage με το παλιό κατώφλι και το `act` stage με το νέο, δηλαδή να
    // ταξινομηθεί σύμφωνα με ρύθμιση που δεν υπήρξε ποτέ. Η κλήση γίνεται
    // **πριν** το `fetchContent` και **ακριβώς μία φορά** ανά job· ταξιδεύει
    // μέσα στο context, όχι ως ξεχωριστή παράμετρος — τα stages δεν έχουν
    // άλλο τρόπο να δουν ρυθμίσεις.
    const settings = await this.settings.snapshot();

    const ctx: PipelineContext = {
      zohoMessageId,
      summary: toSummary(record),
      settings,
      ...(forceFreshClassification === true
        ? { forceFreshClassification: true }
        : {}),
    };

    try {
      // Το status **αυτής** της στιγμής είναι η βάση σύγκρισης των ελέγχων
      // ζωής (D36): αν αλλάξει ενώ τρέχουμε, το μήνυμα δεν είναι πια δικό μας.
      await this.execute(ctx, record.status);
    } catch (error) {
      await this.markNeedsReview(ctx, error);
      throw error instanceof StageError ? error.cause : error;
    }
  }

  private async execute(
    ctx: PipelineContext,
    claimedStatus: ProcessedMessageStatus,
  ): Promise<void> {
    const content = await stage('fetchContent', () =>
      this.fetchContent.execute(ctx),
    );

    await stage('normalize', () =>
      Promise.resolve(this.normalize.execute(ctx, content)),
    );

    // Πρώτο match κερδίζει: αν ο κανόνας αποφάσισε, **καμία** κλήση στο LLM.
    const ruled = await stage('rules', () => this.rules.execute(ctx));

    let outcome: DecisionOutcome;

    if (ruled !== null) {
      outcome = ruled;
    } else {
      if (await this.abandoned(ctx, 'llm', claimedStatus)) {
        return;
      }
      outcome = await stage('llm', () => this.llm.execute(ctx));
    }

    ctx.decision = outcome.decision;
    ctx.decisionPath = outcome.decisionPath;

    if (await this.abandoned(ctx, 'act', claimedStatus)) {
      return;
    }

    const actResult = await stage('act', () =>
      this.act.execute(ctx, outcome.decision),
    );

    await stage('finalize', () =>
      this.finalize.execute(ctx, outcome, actResult),
    );

    this.logger.log(
      `[${ctx.zohoMessageId}] pipeline ολοκληρώθηκε: ` +
        `${outcome.decision.kind} path=${outcome.decisionPath}`,
    );
  }

  /**
   * **Ο έλεγχος ζωής** (D36): ζει ακόμη το μήνυμα που πιάσαμε, ή το έκλεισε
   * κάποιος άλλος ενώ τρέχαμε;
   *
   * **Πού μπαίνει και γιατί όχι σε κάθε stage.** Μία ανάγνωση της εγγραφής
   * (~1ms) απέναντι σε μία **χρεώσιμη** κλήση παρόχου (`llm`) ή μία **εγγραφή
   * στο Desk** (`act`) — εκεί και μόνο εκεί αγοράζει κάτι. Το `fetchContent`
   * τρέχει αμέσως μετά την αρχική ανάγνωση της `run()` και είναι read-only
   * προς το Mail· το `normalize` και το `rules` είναι τοπικά και φθηνά· το
   * `finalize` το προστατεύει ήδη η σύμβαση του `markStatus` — δεν μετακινεί
   * φάκελο όταν η μετάβαση δεν εφαρμόστηκε. Ένας έλεγχος σε αυτά θα πλήρωνε
   * αναγνώσεις χωρίς να αποτρέπει τίποτα.
   *
   * **Το κριτήριο είναι «άλλαξε το status», όχι «δεν είναι CLAIMED».** Η
   * επανάληψη του BullMQ (ως 5 προσπάθειες) ξεκινά από `NEEDS_REVIEW`, αφού
   * την έγραψε η προηγούμενη αποτυχία· ένας έλεγχος «!== CLAIMED» θα
   * μετέτρεπε **κάθε** retry σε σιωπηλό no-op και θα άφηνε μόνιμη κάθε
   * παροδική αστοχία. Καμία λίστα τερματικών status δεν κωδικοποιείται εδώ:
   * ό,τι κι αν προστεθεί αργότερα, η αλλαγή είναι αλλαγή. Το rerun του
   * χειριστή (D33) περνά από `NEEDS_REVIEW → CLAIMED` **πριν** το enqueue,
   * οπότε το δικό του πέρασμα βλέπει σταθερό `CLAIMED`.
   *
   * Η ανάγνωση τυλίγεται στο `stage()` του σταδίου που επρόκειτο να τρέξει:
   * αν πέσει η Mongo, η αστοχία χρεώνεται εκεί που έγινε και ακολουθεί το
   * κανονικό δίχτυ, αντί να μεταμφιεστεί σε αστοχία του `fetchContent`.
   */
  private async abandoned(
    ctx: PipelineContext,
    before: PipelineStage,
    claimedStatus: ProcessedMessageStatus,
  ): Promise<boolean> {
    const current = await stage(before, async () => {
      const record = await this.processedMessages.findByMessageId(
        ctx.zohoMessageId,
      );
      return record?.status ?? null;
    });

    if (current === claimedStatus) {
      return false;
    }

    // Ποτέ σιωπηλά — και ποτέ εγγραφή status: την αιτία την έχει ήδη γράψει
    // όποιος έκλεισε το μήνυμα (ο reaper στο `lastError`, ο χειριστής στο
    // ίχνος ενεργειών του D33). Ένα `NEEDS_REVIEW` από εδώ θα ανέσταινε στην
    // ουρά του χειριστή μήνυμα που κάποιος έκλεισε επίτηδες.
    this.logger.warn(
      `[${ctx.zohoMessageId}] Η επεξεργασία εγκαταλείπεται πριν το στάδιο ` +
        `${before}: το status άλλαξε από ${claimedStatus} σε ` +
        `${current ?? 'ΑΓΝΩΣΤΟ (δεν υπάρχει εγγραφή)'} ενώ ο worker έτρεχε ` +
        '(claim reaper ή ενέργεια χειριστή — D36). Καμία κλήση παρόχου, ' +
        'καμία εγγραφή: την αιτία την έχει ήδη γράψει όποιος το έκλεισε.',
    );

    return true;
  }

  /**
   * Το δίχτυ: κάθε ανεπανόρθωτο σφάλμα αφήνει το μήνυμα σε `NEEDS_REVIEW`,
   * ώστε να το δει άνθρωπος αντί να εξαφανιστεί. Η αποτυχία **αυτής** της
   * εγγραφής δεν σκεπάζει το αρχικό σφάλμα — λογάρεται και μόνο.
   */
  private async markNeedsReview(
    ctx: PipelineContext,
    error: unknown,
  ): Promise<void> {
    const failed = error instanceof StageError ? error.stage : 'fetchContent';
    const cause = error instanceof StageError ? error.cause : error;

    this.metrics.recordFailure(failed);

    this.logger.error(
      `[${ctx.zohoMessageId}] Το στάδιο ${failed} απέτυχε (${describe(cause)}) — ` +
        'το μήνυμα πάει σε NEEDS_REVIEW και το job θα ξαναδοκιμαστεί.',
    );

    try {
      await this.processedMessages.markStatus(ctx.zohoMessageId, {
        status: 'NEEDS_REVIEW',
        decisionPath: 'FALLBACK',
        // Κωδικοί μόνο: το μήνυμα ενός σφάλματος μπορεί να κουβαλά
        // περιεχόμενο του email και το `lastError` διαβάζεται από αναφορές.
        lastError: `${failed}:${describe(cause)}`,
      });
    } catch (writeError) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Η εγγραφή NEEDS_REVIEW απέτυχε ` +
          `(${describe(writeError)}) — το job θα ξαναδοκιμαστεί.`,
      );
    }
  }
}

/** Τυλίγει ένα στάδιο ώστε το σφάλμα να ξέρει από πού ήρθε. */
async function stage<T>(
  name: PipelineStage,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new StageError(name, error);
  }
}

/**
 * Η εγγραφή του `processed_messages` → `MailMessageSummary`.
 *
 * Τα `fromName` / `hasAttachment` λείπουν σκόπιμα: δεν αποθηκεύονται στο
 * claim, και μια δεύτερη κλήση στο Zoho μόνο γι' αυτά θα διπλασίαζε το κόστος
 * ανά μήνυμα. Συνέπεια: η επαφή στο Desk φτιάχνεται με το local part του
 * email (δες `act.stage.ts`) και δεν μπαίνει tag συνημμένων.
 *
 * Ούτε το νήμα έρχεται από εδώ: το `zohoThreadId` της εγγραφής είναι κενό
 * μέχρι το `finalize`, γιατί το Zoho δεν το δίνει στο `messages/view`. Το
 * υπολογίζει ξανά το `fetch-content` stage σε κάθε απόπειρα — ντετερμινιστικά,
 * από τα ίδια headers.
 */
function toSummary(record: ProcessedMessage): MailMessageSummary {
  return {
    messageId: record.zohoMessageId,
    folderId: record.folderId,
    fromAddress: record.fromAddress,
    subject: record.subject,
    receivedTime: record.receivedTime,
  };
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά περιεχόμενο του email. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
