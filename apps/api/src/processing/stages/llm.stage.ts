import { Injectable, Logger } from '@nestjs/common';

import { buildClassificationSchema } from '../../classification/llm/classification.schema';
import {
  LlmClassifierService,
  decideFromClassification,
} from '../../classification/llm/classifier.service';
import type { LlmClassifierSettings } from '../../classification/llm/classifier.service';
import { PROMPT_VERSION } from '../../classification/llm/prompt';
import { MetricsService } from '../../metrics/metrics.service';
import { ClassificationAuditRepository } from '../../persistence/repositories/classification-audit.repository';
import { Decision, PipelineContext } from '../pipeline.types';
import {
  DecisionOutcome,
  FALLBACK_REASONS,
  decideFromLlm,
} from './decide.stage';

/**
 * Το `detail` με το οποίο ο classifier (T20) σημειώνει ανοιχτό κύκλωμα.
 * Είναι το **μόνο** σήμα που έχει η pipeline για την κατάσταση του breaker:
 * το instance ζει ιδιωτικά μέσα στον classifier, και το να εκτεθεί θα σήμαινε
 * δημόσιο API για εσωτερική κατάσταση. Ο κωδικός είναι σταθερός και
 * κατοχυρωμένος με test και στις δύο πλευρές.
 */
const CIRCUIT_OPEN_DETAIL = 'circuit_open';

/**
 * Η κλήση στο μοντέλο — καλείται **μόνο** όταν ο rule engine επέστρεψε `null`.
 *
 * Το stage δεν χειρίζεται σφάλματα, γιατί δεν υπάρχουν: ο `classify()`
 * εγγυάται ότι δεν πετά ποτέ και μεταφράζει κάθε αστοχία σε `NEEDS_REVIEW` με
 * κωδικό (T20). Η δουλειά που μένει είναι τρία πράγματα που ο classifier δεν
 * μπορεί να ξέρει: αν η ταξινόμηση **έχει ήδη γίνει** σε προηγούμενη
 * προσπάθεια, ποιο `decisionPath` αντιστοιχεί στην έκβαση, και τι λέει η
 * έκβαση για την **υγεία** του LLM.
 *
 * **Η ταξινόμηση γίνεται μία φορά ανά μήνυμα.** Όταν αποτύχει στάδιο *μετά*
 * το `llm` (το `act` με HTTP 422 στο περιστατικό που γέννησε αυτόν τον
 * κώδικα), το BullMQ ξανατρέχει ολόκληρη την pipeline. Χωρίς
 * επαναχρησιμοποίηση, η δεύτερη προσπάθεια ξαναρωτά το μοντέλο — και ένα
 * αδύναμο μοντέλο μπορεί να απαντήσει το αντίθετο με την **ίδια** βεβαιότητα.
 * Η επανάληψη γίνεται ρίψη νομίσματος πάνω σε αίτημα πελάτη, και χρεώνεται
 * ξανά. Η αποθηκευμένη ταξινόμηση ζει στο `classification_audit`, που
 * γράφεται **πριν** το `act` — σε αντίθεση με το `processed_messages.decision`
 * που το γράφει το `finalize`, δηλαδή μετά.
 */
@Injectable()
export class LlmStage {
  private readonly logger = new Logger(LlmStage.name);

  constructor(
    private readonly classifier: LlmClassifierService,
    private readonly metrics: MetricsService,
    private readonly audits: ClassificationAuditRepository,
  ) {}

  /**
   * Οι ρυθμίσεις διαβάζονται **μόνο** από `ctx.settings` (D17, T30): το ίδιο
   * κατώφλι πρέπει να ισχύει και για την αρχική ταξινόμηση και για την
   * επαναχρησιμοποίησή της σε επανάληψη του job.
   */
  async execute(ctx: PipelineContext): Promise<DecisionOutcome> {
    const settings = ctx.settings;
    const replayed = await this.replayStoredClassification(ctx, settings);

    if (replayed !== null) {
      const outcome = decideFromLlm(replayed);

      // Το gauge του circuit breaker **δεν** αγγίζεται: καμία κλήση δεν έγινε,
      // άρα δεν μάθαμε τίποτα για την υγεία του μοντέλου. Να γράφαμε
      // «κλειστό», μια επανάληψη θα έσβηνε από το dashboard ένα κύκλωμα που
      // είναι ακόμη ανοιχτό.
      this.logger.log(
        `[${ctx.zohoMessageId}] llm → ${replayed.kind} path=${outcome.decisionPath} ` +
          '(επαναχρησιμοποίηση αποθηκευμένης ταξινόμησης — καμία κλήση στο μοντέλο)',
      );

      return outcome;
    }

    const decision = await this.classifier.classify(ctx, settings);
    const outcome = decideFromLlm(decision);

    this.trackCircuitBreaker(decision);

    this.logger.log(
      `[${ctx.zohoMessageId}] llm → ${decision.kind} path=${outcome.decisionPath}`,
    );

    return outcome;
  }

  /**
   * Η απόφαση της προηγούμενης προσπάθειας, ή `null` αν δεν υπάρχει.
   *
   * Η απόφαση **ξαναπαράγεται** από την αποθηκευμένη ταξινόμηση με τον ίδιο
   * κανόνα κατωφλίου που χρησιμοποίησε η πρώτη προσπάθεια
   * (`decideFromClassification`, μία πηγή αλήθειας) — το κατώφλι είναι
   * config, δεν αλλάζει ανάμεσα σε δύο προσπάθειες του ίδιου job.
   *
   * Κάθε αστοχία εδώ οδηγεί σε κανονική κλήση στο μοντέλο: η
   * επαναχρησιμοποίηση είναι βελτιστοποίηση ορθότητας, όχι προϋπόθεση
   * λειτουργίας, και δεν επιτρέπεται να ρίξει την pipeline.
   *
   * Κόστος στην κανονική ροή: ένα indexed `findOne` που δεν βρίσκει τίποτα —
   * ασύγκριτα φθηνότερο από τη δεύτερη κλήση στο μοντέλο που αποτρέπει, και
   * χωρίς να χρειάζεται το stage να ξέρει σε ποια προσπάθεια βρίσκεται.
   */
  private async replayStoredClassification(
    ctx: PipelineContext,
    settings: LlmClassifierSettings,
  ): Promise<Decision | null> {
    // **Το rerun του χειριστή ζητά ρητά φρέσκια κρίση** (D33, T83): η
    // παράκαμψη είναι στο *διάβασμα* και μόνο — το `classification_audit`
    // παραμένει append-only (D30), η νέα κρίση γράφεται δίπλα στην παλιά και
    // τίποτα δεν σβήνεται. Χωρίς αυτόν τον έλεγχο το rerun θα επέστρεφε την
    // αποθηκευμένη απόφαση και θα κατέληγε στο ίδιο `NEEDS_REVIEW`.
    if (ctx.forceFreshClassification === true) {
      this.logger.log(
        `[${ctx.zohoMessageId}] rerun: παράκαμψη της αποθηκευμένης ` +
          'ταξινόμησης — φρέσκια κλήση στο μοντέλο.',
      );
      return null;
    }

    let stored: Record<string, unknown> | null;

    try {
      stored = await this.audits.findLatestClassification(
        ctx.zohoMessageId,
        PROMPT_VERSION,
      );
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η ανάγνωση προηγούμενης ταξινόμησης απέτυχε ` +
          `(${describe(error)}) — κανονική κλήση στο μοντέλο.`,
      );
      return null;
    }

    if (stored === null) {
      return null;
    }

    // Η εγγραφή του audit είναι `Mixed`: ό,τι κι αν βρεθεί εκεί περνά ξανά από
    // το συμβόλαιο πριν γίνει απόφαση — φθαρμένη ή παλιάς μορφής ταξινόμηση
    // στέλνει το μήνυμα στο μοντέλο, ποτέ σε αυθαίρετη απόφαση. Το συμβόλαιο
    // χτίζεται από την **ίδια** λίστα τμημάτων του snapshot: ταξινόμηση που
    // αποθηκεύτηκε με άλλη ρύθμιση δεν επαναχρησιμοποιείται.
    const departments = Array.isArray(settings?.zohoDeskDepartments)
      ? settings.zohoDeskDepartments
      : [];
    // Και οι κανόνες τακτοποίησης (D28): με ρυθμισμένους κανόνες η ταξινόμηση
    // κουβαλά `skippedRule`/`skippedRuleConfidence`, και ένα schema χτισμένο
    // μόνο από τα τμήματα θα τα απέρριπτε ως άγνωστα κλειδιά — κάθε επανάληψη
    // θα ξαναρωτούσε το μοντέλο, ακριβώς εκεί που υπάρχει η ρύθμιση.
    const skippedRules = Array.isArray(settings?.zohoMailSkippedRules)
      ? settings.zohoMailSkippedRules
      : [];
    // Και τα σκαλιά προτεραιότητας (D31): με ρυθμισμένη λίστα το `priority`
    // της ταξινόμησης είναι `key` της ρύθμισης, και ένα schema χτισμένο χωρίς
    // αυτήν κρατά το enum του D13 — θα απέρριπτε την ίδια του την ταξινόμηση.
    const priorities = Array.isArray(settings?.zohoDeskPriorities)
      ? settings.zohoDeskPriorities
      : [];
    const parsed = buildClassificationSchema(
      departments,
      skippedRules,
      priorities,
    ).safeParse(stored);

    if (!parsed.success) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η αποθηκευμένη ταξινόμηση δεν περνά το schema — ` +
          'κανονική κλήση στο μοντέλο.',
      );
      return null;
    }

    return decideFromClassification(parsed.data, settings);
  }

  /**
   * Το gauge ενημερώνεται **μόνο** όταν η έκβαση λέει κάτι για το κύκλωμα:
   *
   * - ρητό `circuit_open` → ανοιχτό.
   * - πραγματική απάντηση του μοντέλου (ό,τι δεν είναι λόγος fallback,
   *   συμπεριλαμβανομένου του `LOW_CONFIDENCE`) → κλειστό.
   * - τα υπόλοιπα (π.χ. `CONTENT_EMPTY`: δεν έγινε ποτέ κλήση) → **καμία**
   *   αλλαγή. Να γράφαμε `false` εκεί, ένα άδειο email θα «έκλεινε» στο
   *   dashboard ένα κύκλωμα που είναι ακόμη ανοιχτό.
   */
  private trackCircuitBreaker(decision: Decision): void {
    if (decision.kind !== 'NEEDS_REVIEW') {
      this.metrics.setCircuitBreakerOpen(false);
      return;
    }

    if (
      decision.reason === 'LLM_UNAVAILABLE' &&
      decision.detail === CIRCUIT_OPEN_DETAIL
    ) {
      this.metrics.setCircuitBreakerOpen(true);
      return;
    }

    if (!FALLBACK_REASONS.includes(decision.reason)) {
      this.metrics.setCircuitBreakerOpen(false);
    }
  }
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά περιεχόμενο του email. */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
