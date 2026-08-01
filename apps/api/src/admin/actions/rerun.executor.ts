import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import type {
  OperatorAction,
  OperatorActionOutcome,
  OperatorActionResponse,
} from '@auto-tickets/shared';

import { TRIAGE_JOB_ID_PREFIX } from '../../ingestion/poller.service';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { toOperatorActions } from '../../persistence/repositories/processed-message.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import {
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from '../../queue/queue.constants';

/** Το status από το οποίο — και μόνο από το οποίο — ξεκινά το rerun (D33 v1). */
const REQUIRED_STATUS = 'NEEDS_REVIEW';

/**
 * Ο κωδικός της μοναδικής αστοχίας που ξέρει αυτή η ενέργεια: το job δεν μπήκε
 * στην ουρά. **Κωδικός, όχι μήνυμα εξαίρεσης** — το ίχνος και το `lastError`
 * διαβάζονται από αναφορές και δεν επιτρέπεται να κουβαλήσουν κείμενο.
 */
const QUEUE_ERROR = 'QUEUE_UNAVAILABLE';

/**
 * **Rerun** (D33): το μήνυμα ξαναμπαίνει στην ουρά για **πλήρες** πέρασμα από
 * την pipeline, με το snapshot ρυθμίσεων της στιγμής που θα τρέξει και με
 * **φρέσκια** κλήση στο μοντέλο.
 *
 * Τρία πράγματα ορίζουν αυτό το αρχείο — και τα τρία υπάρχουν επειδή ένα
 * αφελές rerun θα ήταν **σιωπηλό no-op**:
 *
 * 1. **`forceFreshClassification` στο payload.** Το llm stage διαβάζει το
 *    `classification_audit` ως replay store και δεν ξαναρωτά το μοντέλο· χωρίς
 *    το flag το rerun θα επέστρεφε την αποθηκευμένη απόφαση και θα κατέληγε
 *    στο ίδιο `NEEDS_REVIEW`. Το flag ταξιδεύει **μόνο** μέσα σε αυτό το job:
 *    δεν είναι ρύθμιση και δεν αλλάζει τη συμπεριφορά κανενός άλλου
 *    περάσματος. Το audit μένει append-only (D30) — η νέα κρίση γράφεται
 *    δίπλα στην παλιά, τίποτα δεν σβήνεται.
 * 2. **Δικό του jobId.** Το BullMQ κάνει dedup στο `jobId` και κρατά τα
 *    completed 24 ώρες (`removeOnComplete: {age: 86_400}`): ένα `add` με το
 *    αρχικό `mail-<id>` θα **αγνοούνταν χωρίς σφάλμα**. Ο αύξων έρχεται από το
 *    μήκος του `operatorActions[]` μετά το push — ντετερμινιστικός, μοναδικός
 *    ανά rerun, χωρίς δεύτερη ανάγνωση και χωρίς τυχαιότητα.
 * 3. **Καμία μισοτελειωμένη κατάσταση.** Αν το `add` αποτύχει, το status
 *    γυρίζει σε `NEEDS_REVIEW` επί τόπου: ο claim reaper θα μάζευε ένα
 *    παρατημένο `CLAIMED`, αλλά μετά από ώρα — ενώ ο χειριστής περιμένει
 *    απάντηση τώρα.
 *
 * **Κανένας guard λειτουργίας** (D29/D33): το rerun δεν γράφει τίποτα προς τα
 * έξω το ίδιο, ούτε στο Mail ούτε στο Desk — γι' αυτό δεν έχει καν Zoho
 * clients στα dependencies του. Η pipeline θα εφαρμόσει ό,τι επιτρέπει το
 * τρέχον σκαλί, όπως για κάθε άλλο μήνυμα.
 *
 * **Καμία παράμετρος ρυθμίσεων** στο `execute`, σε αντίθεση με τα δύο αδέρφια
 * του: δεν διαβάζει ούτε ένα πεδίο του snapshot. Το πέρασμα θα πάρει το **δικό
 * του** snapshot όταν τρέξει (D17) — ένα snapshot περασμένο από εδώ θα ήταν
 * παλιό ως τη στιγμή που θα χρησίμευε, και ένα όρισμα που αγνοείται θα
 * υπονοούσε ότι η ενέργεια σέβεται τις ρυθμίσεις της στιγμής του κλικ.
 */
@Injectable()
export class RerunExecutor {
  private readonly logger = new Logger(RerunExecutor.name);

  constructor(
    private readonly messages: ProcessedMessageRepository,
    @Inject(TRIAGE_QUEUE) private readonly queue: Queue<TriageJobData>,
  ) {}

  /**
   * `null` σημαίνει «η μετάβαση δεν έγινε δεκτή» — το μήνυμα δεν υπάρχει ή δεν
   * είναι (πια) `NEEDS_REVIEW`. Ο καλών το μεταφράζει σε `409`/`404`: ο
   * executor δεν ξέρει από HTTP.
   */
  async execute(zohoMessageId: string): Promise<OperatorActionResponse | null> {
    const message = await this.messages.applyOperatorAction({
      zohoMessageId,
      from: REQUIRED_STATUS,
      // Το in-flight πέρασμα φαίνεται ως αυτό που είναι, και το conditional
      // update κλειδώνει τα διπλά rerun όπως στις άλλες ενέργειες.
      to: 'CLAIMED',
      action: 'RERUN',
      // Κανένα `decisionPath`: δεν έχει αποφασιστεί τίποτα ακόμη — την απόφαση
      // θα τη γράψει το πέρασμα που ξεκινά τώρα. Το `lastError` της
      // προηγούμενης απόπειρας όμως καθαρίζει: αφορά κύκλο που έκλεισε.
      patch: { lastError: null },
    });

    if (message === null) {
      return null;
    }

    const trace = toOperatorActions(message.operatorActions);
    // Append-only ίχνος: η γραμμή που μόλις γράφτηκε είναι πάντα η τελευταία.
    const index = trace.length - 1;

    const failure = await this.enqueue(zohoMessageId, trace.length);

    if (failure !== undefined) {
      return this.rollback(message, trace, index, failure);
    }

    await this.messages.completeOperatorAction(zohoMessageId, index, 'OK');

    return respond(message, message.status, trace, index, 'OK');
  }

  /**
   * Βάζει το job. Επιστρέφει τον **κωδικό** της αστοχίας ή `undefined` όταν
   * όλα πήγαν καλά — ποτέ εξαίρεση προς τα πάνω: η επαναφορά είναι μέρος της
   * ενέργειας, όχι χειρισμός σφάλματος του καλούντος.
   *
   * Ο αύξων είναι το μήκος του ίχνους **μετά** το push: `1` για το πρώτο
   * rerun, `2` για το επόμενο, και ποτέ ίσος με το `mail-<id>` του poller.
   */
  private async enqueue(
    zohoMessageId: string,
    sequence: number,
  ): Promise<string | undefined> {
    const jobId = `${TRIAGE_JOB_ID_PREFIX}${zohoMessageId}-rerun-${sequence}`;

    try {
      await this.queue.add(
        TRIAGE_QUEUE_NAME,
        {
          zohoMessageId,
          // Χωρίς αυτό το rerun διαβάζει την παλιά κρίση από το replay store
          // και καταλήγει στο ίδιο ακριβώς `NEEDS_REVIEW` (D33).
          forceFreshClassification: true,
        },
        { jobId },
      );

      this.logger.log(
        `[${zohoMessageId}] rerun: το μήνυμα ξαναμπήκε στην ουρά ` +
          `jobId=${jobId} με φρέσκια κρίση.`,
      );

      return undefined;
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Το job του rerun δεν μπήκε στην ουρά ` +
          `(${describe(error)}) — το μήνυμα επιστρέφει σε ${REQUIRED_STATUS}.`,
      );

      return QUEUE_ERROR;
    }
  }

  /**
   * Η επαναφορά της μετάβασης. Το ίχνος **δεν** σβήνεται: κρατά την αποτυχία
   * με τον κωδικό της (ορατή αποτυχία, ποτέ σιωπηλή επαναφορά), και η απάντηση
   * λέει `NEEDS_REVIEW` — ό,τι πραγματικά ισχύει τώρα, όχι το `CLAIMED` του
   * εγγράφου που επέστρεψε η μετάβαση.
   */
  private async rollback(
    message: ProcessedMessage,
    trace: OperatorAction[],
    index: number,
    error: string,
  ): Promise<OperatorActionResponse> {
    await this.messages.markStatus(message.zohoMessageId, {
      status: REQUIRED_STATUS,
      lastError: error,
    });
    await this.messages.completeOperatorAction(
      message.zohoMessageId,
      index,
      'FAILED',
      error,
    );

    return respond(message, REQUIRED_STATUS, trace, index, 'FAILED', error);
  }
}

/** Η απάντηση — ίδιο σχήμα με dismiss/approve, μία ανάγνωση για το UI. */
function respond(
  message: ProcessedMessage,
  status: ProcessedMessage['status'],
  trace: OperatorAction[],
  index: number,
  outcome: OperatorActionOutcome,
  error?: string,
): OperatorActionResponse {
  const action = {
    ...trace[index],
    outcome,
    ...(error !== undefined ? { error } : {}),
  };

  return {
    zohoMessageId: message.zohoMessageId,
    status,
    // Ό,τι έλεγε πριν: το rerun δεν αποφασίζει, το πέρασμα που ξεκινά θα το
    // ξαναγράψει μόνο του.
    decisionPath: message.decisionPath,
    action,
    operatorActions: [...trace.slice(0, index), action],
  };
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά δεδομένα του μηνύματος. */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
