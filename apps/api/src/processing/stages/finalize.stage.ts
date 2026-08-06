import { Injectable, Logger } from '@nestjs/common';

import { MetricsService } from '../../metrics/metrics.service';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { Decision, PipelineContext } from '../pipeline.types';
import {
  ActResult,
  ActStage,
  DispositionAction,
  DispositionResult,
} from './act.stage';
import { DecisionOutcome, statusFor } from './decide.stage';

/**
 * Το τελευταίο stage — και το μόνο σημείο όπου κλειδώνει η **σειρά**:
 *
 * 1. Εγγραφή στο `processed_messages` (status, μονοπάτι, ticket, shadow mode).
 * 2. **Μόνο μετά**, η έκβαση του email: μετακίνηση σε φάκελο, ετικέτα ή και
 *    τα δύο, ανάλογα με το disposition της απόφασης (D24).
 * 3. Αποτυχία της έκβασης → `warn` και τέλος. Το status **δεν** αλλάζει.
 * 4. Status που **δεν έγινε δεκτό** (το repository αρνείται `SKIPPED` πάνω σε
 *    μήνυμα που περιμένει ανθρώπινη κρίση) → `warn` και καμία έκβαση.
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
 * Η ίδια λογική δικαιολογεί και το ότι η αποτυχία του Mongo **ακυρώνει** την
 * έκβαση: χωρίς γραμμένο status, το email πρέπει να μείνει εκεί που το βλέπει
 * άνθρωπος, ασήμαντο.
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
  ): Promise<void> {
    // Σε shadow mode η αλήθεια είναι το `wouldBe` του act stage — εκεί
    // ξέρουμε τι *θα* γινόταν. Το `?? outcome.decision` καλύπτει το θεωρητικό
    // ενδεχόμενο act που επιστρέφει `executed:false` χωρίς `wouldBe`.
    const decision = actResult.executed
      ? outcome.decision
      : (actResult.wouldBe ?? outcome.decision);

    const shadowMode = !actResult.executed;
    const status = statusFor(decision.kind);

    // ── Βήμα 1: Mongo. Αν σκάσει, ανεβαίνει — και δεν γίνεται καμία έκβαση. ──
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
      // D28 — ό,τι **αποφασίστηκε**, πριν και ανεξάρτητα από την έκβαση: το
      // «γιατί αυτό το email πήγε εκεί» απαντιέται από τη Mongo, όχι από τα
      // logs. Ρητό `null` παντού αλλού, με το ίδιο σκεπτικό του `decision`.
      skippedRuleKey:
        decision.kind === 'SKIP' ? (decision.skippedRuleKey ?? null) : null,
      // D37 — ο **λόγος** της απόφασης παύει να ζει μόνο στη γραμμή του log.
      // Διαβάζεται από το ίδιο `decision` με τα παραπάνω, άρα σε shadow mode
      // από το `wouldBe`: εκεί η αλήθεια είναι τι *θα* γινόταν. Ρητό `null` σε
      // ticket/append, με το ίδιο σκεπτικό του `skippedRuleKey`.
      decisionReason: hasReason(decision) ? decision.reason : null,
      decisionDetail: hasReason(decision) ? (decision.detail ?? null) : null,
      deskTicketId: actResult.deskTicketId ?? null,
      shadowMode,
      // D29 — από το `actResult` και **ποτέ** από τα `ctx.settings`: το
      // finalize δεν διαβάζει ρυθμίσεις μόνο του (δες το βήμα 2 πιο κάτω).
      // Μόνο το act stage ξέρει τι ίσχυε τη στιγμή που εκτελούσε, γι' αυτό το
      // πεδίο του `ActResult` δεν είναι optional. Δεν αγγίζει το `status`: ένα
      // μήνυμα που θα γινόταν ticket γράφεται `TICKETED` — ότι δεν υπάρχει
      // ticket id το λέει αυτό το πεδίο, όχι μια τέταρτη τιμή status.
      deskWritesEnabled: actResult.deskWritesEnabled,
      lastError: null,
    });

    // Το repository αρνείται μεταβάσεις που θα έσβηναν απόφαση — σήμερα το
    // `SKIPPED` πάνω σε μήνυμα που περιμένει ανθρώπινη κρίση. Τότε δεν
    // γράφτηκε τίποτα, οπότε **τίποτα δεν προχωρά**: ούτε μετρικές (θα
    // μετρούσαν έκβαση που δεν ισχύει) ούτε — κυρίως — η έκβαση του email.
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

    this.metrics.recordMessage(decision.kind, outcome.decisionPath, shadowMode);

    // ── Βήμα 2: έκβαση. Ό,τι κι αν γίνει εδώ, το status μένει. ──
    // Το finalize δεν διαβάζει καμία ρύθμιση μόνο του· το `disposeOf`
    // του act stage διαβάζει μόνο του από `ctx.settings` (D17, T30).
    const disposition = await this.dispose(ctx, decision);

    // Η γραμμή γράφεται **μετά** την έκβαση, ώστε να λέει τι όντως έγινε: μετά
    // το D24 ένα `label` και ένα `move` θα διαβάζονταν ολόιδια. Η σειρά
    // Mongo → έκβαση δεν αγγίζεται — μόνο η στιγμή του log.
    this.logger.log(
      `[${ctx.zohoMessageId}] finalize: status=${status} ` +
        `path=${outcome.decisionPath} shadowMode=${shadowMode} ` +
        `deskTicketId=${actResult.deskTicketId ?? '-'} ` +
        `έκβαση=${describeApplied(disposition.applied)}` +
        warningSuffix(actResult, disposition),
    );
  }

  /**
   * Η έκβαση δεν επιτρέπεται να ακυρώσει το finalize με κανέναν τρόπο — ούτε
   * με επιστρεφόμενο warning ούτε με εξαίρεση. Το `act` stage την κάνει ήδη μη
   * μοιραία· το `try/catch` εδώ καλύπτει το ενδεχόμενο να αλλάξει αυτό κάποτε,
   * ώστε η εγγυημένη συμπεριφορά να μην εξαρτάται από άλλο αρχείο.
   */
  private async dispose(
    ctx: PipelineContext,
    decision: Decision,
  ): Promise<DispositionResult> {
    try {
      const result = await this.act.disposeOf(ctx, decision);
      const warnings = result.warnings ?? [];

      if (warnings.length > 0) {
        // Σε `both` μπορεί να έγινε το ένα σκέλος και να απέτυχε το άλλο — η
        // γραμμή το λέει, αλλιώς το warning διαβάζεται ως ολική αποτυχία.
        const done =
          result.applied.length > 0
            ? `η έκβαση εκτελέστηκε εν μέρει (${describeApplied(result.applied)})`
            : 'η έκβαση δεν εκτελέστηκε';

        this.logger.warn(
          `[${ctx.zohoMessageId}] ${done}: ${warnings.join(',')} — ` +
            'το status παραμένει αυτό που γράφτηκε.',
        );
      }

      return result;
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η έκβαση του email απέτυχε ` +
          `(${describe(error)}) — το status παραμένει αυτό που γράφτηκε.`,
      );
      return { applied: [] };
    }
  }
}

/**
 * Οι δύο εκβάσεις που κουβαλούν λόγο (D37). Type guard και όχι δύο ξεχωριστοί
 * έλεγχοι, ώστε ο compiler να στενεύει το union και να μη χρειάζεται cast για
 * να διαβαστούν τα `reason` / `detail`.
 */
function hasReason(
  decision: Decision,
): decision is Extract<Decision, { kind: 'SKIP' | 'NEEDS_REVIEW' }> {
  return decision.kind === 'SKIP' || decision.kind === 'NEEDS_REVIEW';
}

/** Τι όντως έγινε με το μήνυμα, σε λέξεις που διαβάζει άνθρωπος (D24). */
function describeApplied(applied: readonly DispositionAction[]): string {
  const label = applied.includes('label');
  const move = applied.includes('move');

  if (label && move) {
    return 'και τα δύο';
  }
  if (label) {
    return 'ετικέτα';
  }
  return move ? 'μετακίνηση' : 'καμία';
}

/**
 * Τα warnings του act **και** της έκβασης γίνονται ορατά στη γραμμή του
 * finalize, ως κωδικοί. Σε μία λίστα: όποιος διαβάζει τη γραμμή θέλει να δει
 * ό,τι πήγε στραβά στο μήνυμα, όχι σε ποιο βήμα ανήκε.
 */
function warningSuffix(
  actResult: ActResult,
  disposition: DispositionResult,
): string {
  const warnings = [
    ...(actResult.warnings ?? []),
    ...(disposition.warnings ?? []),
  ];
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
