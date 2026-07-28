import { Injectable, Logger } from '@nestjs/common';

import { MetricsService } from '../../metrics/metrics.service';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { Decision, PipelineContext } from '../pipeline.types';
import { ActResult, ActStage } from './act.stage';
import type { ActStageSettings } from './act.stage';
import { DecisionOutcome, statusFor } from './decide.stage';

/**
 * Το τελευταίο stage — και το μόνο σημείο όπου κλειδώνει η **σειρά**:
 *
 * 1. Εγγραφή στο `processed_messages` (status, μονοπάτι, ticket, shadow mode).
 * 2. **Μόνο μετά**, μετακίνηση του email στον φάκελο που του αναλογεί.
 * 3. Αποτυχία της μετακίνησης → `warn` και τέλος. Το status **δεν** αλλάζει.
 * 4. Status που **δεν έγινε δεκτό** (το repository αρνείται `SKIPPED` πάνω σε
 *    μήνυμα που περιμένει ανθρώπινη κρίση) → `warn` και καμία μετακίνηση.
 *
 * Γιατί αυτή η σειρά και όχι η αντίστροφη (που θα ήταν φυσικότερη, αφού το
 * `act` έχει ήδη μιλήσει στο Zoho): η Mongo είναι η πηγή αλήθειας, ο φάκελος
 * όχι. Αν το process πέσει **ανάμεσα** στα δύο βήματα:
 *
 * - με αυτή τη σειρά: το status είναι γραμμένο, το email έμεινε στο inbox.
 *   Ορατό σε άνθρωπο, καμία διπλή δουλειά, καμία απώλεια.
 * - με την αντίστροφη: το email έφυγε από το inbox και η Mongo λέει ακόμη
 *   `CLAIMED`. Το μήνυμα είναι αόρατο **και** στον άνθρωπο (μετακινήθηκε)
 *   **και** στην αναφορά (χωρίς τελικό status) — ακριβώς η σιωπηλή απώλεια
 *   που όλη η σχεδίαση αποφεύγει.
 *
 * Η ίδια λογική δικαιολογεί και το ότι η αποτυχία του Mongo **ακυρώνει** τη
 * μετακίνηση: χωρίς γραμμένο status, το email πρέπει να μείνει εκεί που το
 * βλέπει άνθρωπος.
 */
@Injectable()
export class FinalizeStage {
  private readonly logger = new Logger(FinalizeStage.name);

  constructor(
    private readonly processedMessages: ProcessedMessageRepository,
    private readonly act: ActStage,
    private readonly metrics: MetricsService,
  ) {}

  async execute(
    ctx: PipelineContext,
    outcome: DecisionOutcome,
    actResult: ActResult,
    settings: ActStageSettings,
  ): Promise<void> {
    // Σε shadow mode η αλήθεια είναι το `wouldBe` του act stage — εκεί
    // ξέρουμε τι *θα* γινόταν. Το `?? outcome.decision` καλύπτει το θεωρητικό
    // ενδεχόμενο act που επιστρέφει `executed:false` χωρίς `wouldBe`.
    const decision = actResult.executed
      ? outcome.decision
      : (actResult.wouldBe ?? outcome.decision);

    const shadowMode = !actResult.executed;
    const status = statusFor(decision.kind);

    // ── Βήμα 1: Mongo. Αν σκάσει, ανεβαίνει — και δεν μετακινείται τίποτα. ──
    const applied = await this.processedMessages.markStatus(ctx.zohoMessageId, {
      status,
      decisionPath: outcome.decisionPath,
      // Το claim δεν το ήξερε — το βρήκε το fetch stage από τα headers.
      zohoThreadId: ctx.threadId ?? null,
      // Το πεδίο `decision` του `processed_messages` κρατά την **ταξινόμηση**
      // του LLM, που υπάρχει μόνο στο `CREATE_TICKET`. Σε κάθε άλλη έκβαση
      // γράφεται ρητό `null` αντί να μείνει ό,τι είχε προηγούμενη απόπειρα.
      decision:
        decision.kind === 'CREATE_TICKET' ? decision.classification : null,
      deskTicketId: actResult.deskTicketId ?? null,
      shadowMode,
      lastError: null,
    });

    // Το repository αρνείται μεταβάσεις που θα έσβηναν απόφαση — σήμερα το
    // `SKIPPED` πάνω σε μήνυμα που περιμένει ανθρώπινη κρίση. Τότε δεν
    // γράφτηκε τίποτα, οπότε **τίποτα δεν προχωρά**: ούτε μετρικές (θα
    // μετρούσαν έκβαση που δεν ισχύει) ούτε — κυρίως — μετακίνηση του email.
    // Το να έφευγε το email από το inbox με τη Mongo να λέει κάτι άλλο είναι
    // ακριβώς η σιωπηλή απώλεια που όλη η σχεδίαση αποφεύγει.
    if (!applied) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Το status ${status} δεν εφαρμόστηκε ` +
          '(η κατάσταση του μηνύματος δεν το επιτρέπει) — το email μένει εκεί ' +
          'που είναι και η προηγούμενη κατάσταση διατηρείται.',
      );
      return;
    }

    this.logger.log(
      `[${ctx.zohoMessageId}] finalize: status=${status} ` +
        `path=${outcome.decisionPath} shadowMode=${shadowMode} ` +
        `deskTicketId=${actResult.deskTicketId ?? '-'}` +
        warningSuffix(actResult),
    );

    this.metrics.recordMessage(decision.kind, outcome.decisionPath, shadowMode);

    // ── Βήμα 2: μετακίνηση. Ό,τι κι αν γίνει εδώ, το status μένει. ──
    // Το snapshot απλώς προωθείται: το finalize δεν διαβάζει καμία ρύθμιση
    // μόνο του, τις χρειάζεται το `moveForDecision` του act stage.
    await this.move(ctx, decision, settings);
  }

  /**
   * Η μετακίνηση δεν επιτρέπεται να ακυρώσει το finalize με κανέναν τρόπο —
   * ούτε με επιστρεφόμενο warning ούτε με εξαίρεση. Το `act` stage την κάνει
   * ήδη μη μοιραία· το `try/catch` εδώ καλύπτει το ενδεχόμενο να αλλάξει αυτό
   * κάποτε, ώστε η εγγυημένη συμπεριφορά να μην εξαρτάται από άλλο αρχείο.
   */
  private async move(
    ctx: PipelineContext,
    decision: Decision,
    settings: ActStageSettings,
  ): Promise<void> {
    try {
      const result = await this.act.moveForDecision(ctx, decision, settings);

      if (result.warning !== undefined) {
        this.logger.warn(
          `[${ctx.zohoMessageId}] Η μετακίνηση του email δεν έγινε ` +
            `(${result.warning}) — το status παραμένει αυτό που γράφτηκε.`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η μετακίνηση του email απέτυχε ` +
          `(${describe(error)}) — το status παραμένει αυτό που γράφτηκε.`,
      );
    }
  }
}

/** Τα warnings του act γίνονται ορατά στη γραμμή του finalize, ως κωδικοί. */
function warningSuffix(actResult: ActResult): string {
  const warnings = actResult.warnings ?? [];
  return warnings.length > 0 ? ` warnings=${warnings.join(',')}` : '';
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά δεδομένα του μηνύματος. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
