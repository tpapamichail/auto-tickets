import { Injectable, Logger } from '@nestjs/common';

import type {
  DepartmentMapping,
  PriorityMapping,
  SkippedRule,
} from '../../config/settings.schema';
import type { SettingsSnapshot } from '../../config/settings.types';
import { MetricsService } from '../../metrics/metrics.service';
import {
  AuditRecord,
  ClassificationAuditRepository,
} from '../../persistence/repositories/classification-audit.repository';
import {
  ClassificationResult,
  Decision,
  NeedsReviewReason,
  PipelineContext,
} from '../../processing/pipeline.types';
import {
  SKIPPED_RULE_NONE,
  buildClassificationSchema,
} from './classification.schema';
import { CircuitBreaker } from './circuit-breaker';
import { CompletionResult, OpenRouterClient } from './openrouter.client';
import { PROMPT_VERSION, buildClassificationPrompt } from './prompt';

/** Ό,τι ξέρουμε για την κλήση όταν έρθει η ώρα να γραφτεί το audit. */
interface CallOutcome {
  /**
   * T72 — Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο: αποστολέας,
   * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
   * ποτέ κλήση (`NO_CALL`).
   *
   * Το system μέρος δεν κρατιέται: χτίζεται αποκλειστικά από ρυθμίσεις — καμία
   * συμβολοσειρά του email δεν φτάνει ποτέ εκεί (δες `buildSystemPrompt`) — και
   * ταυτοποιείται ήδη από τα `promptVersion` + `settingsVersion`.
   */
  sentPrompt: string;
  rawResponse: string;
  parsedResult: ClassificationResult | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

/** Το υποσύνολο των ρυθμίσεων που διαβάζει ο classifier — τίποτα άλλο. */
export type LlmClassifierSettings = Pick<
  SettingsSnapshot,
  | 'llmSupportConfidenceThreshold'
  | 'llmNotSupportConfidenceThreshold'
  | 'llmDepartmentConfidenceThreshold'
  | 'llmSkippedRuleConfidenceThreshold'
  | 'llmCircuitBreakerFailures'
  | 'llmCircuitBreakerCooldownMs'
  | 'zohoDeskDepartments'
  | 'zohoMailSkippedRules'
  | 'zohoDeskPriorities'
>;

const NO_CALL: CallOutcome = {
  sentPrompt: '',
  rawResponse: '',
  parsedResult: null,
  model: '',
  inputTokens: 0,
  outputTokens: 0,
  latencyMs: 0,
};

/**
 * Από redacted κείμενο σε `Decision`.
 *
 * **Εγγύηση: δεν πετά ποτέ.** Κάθε σφάλμα — δικτυακό, schema-miss, σπασμένο
 * context, ακόμη και config που πετάει — μεταφράζεται σε `NEEDS_REVIEW` με
 * κωδικό από το closed enum. Ένα exception που ανέβαινε στην pipeline θα
 * σήμαινε email που δεν έγινε ποτέ ticket και δεν πήγε ποτέ σε άνθρωπο.
 */
@Injectable()
export class LlmClassifierService {
  private readonly logger = new Logger(LlmClassifierService.name);

  /**
   * Το instance ανήκει στο service (δεν είναι ξεχωριστός provider): η
   * κατάσταση μοιράζεται σε όλα τα μηνύματα του ίδιου process, αλλά κάθε
   * testing module ξεκινά με καθαρό breaker.
   */
  private readonly breaker: CircuitBreaker;

  /**
   * Οι ρυθμίσεις της **τρέχουσας** κλήσης. Ο breaker είναι σύγχρονος και
   * μακρόβιος (η κατάστασή του ζει πέρα από ένα μήνυμα), οπότε δεν μπορεί να
   * δεχτεί το snapshot ως παράμετρο· διαβάζει από εδώ τη στιγμή που χρειάζεται
   * τα κατώφλια. `null` πριν την πρώτη κλήση — ο breaker το αντιμετωπίζει ως
   * «άγνωστο κατώφλι» και δεν ανοίγει ποτέ, ποτέ δεν πετά.
   */
  private currentSettings: LlmClassifierSettings | null = null;

  constructor(
    private readonly client: OpenRouterClient,
    private readonly auditRepository: ClassificationAuditRepository,
    private readonly metrics: MetricsService,
  ) {
    this.breaker = new CircuitBreaker({
      failureThreshold: () => this.currentSettings?.llmCircuitBreakerFailures,
      cooldownMs: () => this.currentSettings?.llmCircuitBreakerCooldownMs,
      logger: this.logger,
    });
  }

  /**
   * Οι ρυθμίσεις έρχονται ως **παράμετρος** από το `llm` stage, που τις πήρε
   * από το ένα snapshot του job (D17).
   */
  async classify(
    ctx: PipelineContext,
    settings: LlmClassifierSettings,
  ): Promise<Decision> {
    this.currentSettings = settings;

    try {
      return await this.run(ctx, settings);
    } catch (error) {
      // Δίχτυ ασφαλείας: εδώ φτάνει μόνο ό,τι δεν προβλέψαμε.
      this.logger.error(
        `[${this.messageId(ctx)}] Απρόβλεπτο σφάλμα ταξινόμησης: ${describe(error)}`,
      );
      return needsReview('LLM_ERROR', 'unexpected_classifier_error');
    }
  }

  private async run(
    ctx: PipelineContext,
    settings: LlmClassifierSettings,
  ): Promise<Decision> {
    const zohoMessageId = this.messageId(ctx);
    const redactedText = ctx?.redactedText;
    // T30 (D17): με ποιο snapshot ρυθμίσεων κρίθηκε — έρχεται από το ίδιο
    // context, όχι από δεύτερη ανάγνωση του `SettingsService`.
    const settingsVersion = settingsVersionOf(ctx);

    if (ctx?.redactionBlock !== undefined) {
      // Κανένα audit: δεν υπήρξε ούτε input προς το LLM ούτε κλήση. Ο λόγος
      // είναι τιμή enum, ποτέ περιεχόμενο — δες `BlockReason`.
      this.logger.warn(
        `[${zohoMessageId}] Ο redactor μπλόκαρε το κείμενο (${ctx.redactionBlock}) — ` +
          'NEEDS_REVIEW χωρίς κλήση στο LLM.',
      );
      return needsReview('CONTENT_BLOCKED_SENSITIVE', ctx.redactionBlock);
    }

    if (typeof redactedText !== 'string') {
      // Κανένα audit: δεν υπήρξε ούτε input προς το LLM ούτε κλήση — δεν
      // υπάρχει τίποτα να καταγραφεί στο ιστορικό κλήσεων.
      this.logger.warn(
        `[${zohoMessageId}] Δεν υπάρχει redacted κείμενο — NEEDS_REVIEW χωρίς κλήση στο LLM.`,
      );
      return needsReview('CONTENT_UNAVAILABLE');
    }

    if (redactedText.trim() === '') {
      this.logger.warn(
        `[${zohoMessageId}] Το redacted κείμενο είναι κενό — NEEDS_REVIEW χωρίς κλήση στο LLM.`,
      );
      return needsReview('CONTENT_EMPTY');
    }

    const redactedSubject = ctx?.redactedSubject;

    if (typeof redactedSubject !== 'string') {
      // Το σώμα λογοκρίθηκε αλλά το θέμα λείπει: bug του `normalize` stage. Το
      // `summary.subject` **δεν** μπαίνει ως fallback — είναι αυτούσιο header
      // και θα έστελνε στο LLM ό,τι ακριβώς κλείνει το T59.
      this.logger.warn(
        `[${zohoMessageId}] Υπάρχει redacted σώμα χωρίς redacted θέμα — ` +
          'NEEDS_REVIEW χωρίς κλήση στο LLM.',
      );
      return needsReview('CONTENT_UNAVAILABLE', 'missing_redacted_subject');
    }

    if (this.breaker.isOpen()) {
      // Το audit γράφεται και εδώ, με ειλικρινή κενά πεδία: χωρίς αυτό, μια
      // διακοπή του LLM θα ήταν αόρατη στο ιστορικό ταξινομήσεων.
      await this.writeAudit(
        zohoMessageId,
        redactedText,
        NO_CALL,
        settingsVersion,
      );
      this.logger.warn(
        `[${zohoMessageId}] Το circuit breaker είναι ανοιχτό — NEEDS_REVIEW χωρίς κλήση στο LLM.`,
      );
      return needsReview('LLM_UNAVAILABLE', 'circuit_open');
    }

    // Οι τρεις λίστες έρχονται από το snapshot του job (D17) και ορίζουν και το
    // schema και το system μέρος του prompt — γι' αυτό διαβάζονται μία φορά εδώ
    // και ταξιδεύουν μαζί ως το parsing της απάντησης.
    const departments = readDepartments(settings);
    const skippedRules = readSkippedRules(settings);
    const priorities = readPriorities(settings);

    const prompt = buildClassificationPrompt(
      {
        from: ctx.summary.fromAddress,
        // Μόνο το redacted θέμα — ποτέ το `ctx.summary.subject`, που είναι
        // αυτούσιο header. Το `escapeDelimiterLike` του `prompt.ts` είναι άμυνα
        // σε prompt injection, **όχι** redaction.
        subject: redactedSubject,
        // Μόνο το redacted κείμενο — ποτέ το `ctx.bodyText`.
        body: redactedText,
      },
      departments,
      skippedRules,
      priorities,
    );

    const startedAt = Date.now();
    let completion: CompletionResult;

    try {
      completion = await this.client.complete({
        system: prompt.system,
        user: prompt.user,
        jsonSchema: prompt.jsonSchema,
        schemaName: prompt.schemaName,
      });
    } catch (error) {
      this.breaker.recordFailure();
      await this.writeAudit(
        zohoMessageId,
        redactedText,
        // Το κείμενο **έφυγε** στον τρίτο πάροχο ακόμη κι αν δεν ήρθε ποτέ
        // απάντηση — αυτό ακριβώς θέλει να ελέγξει ο χειριστής (T72).
        {
          ...NO_CALL,
          sentPrompt: prompt.user,
          latencyMs: Date.now() - startedAt,
        },
        settingsVersion,
      );

      const reason: NeedsReviewReason = isTimeout(error)
        ? 'LLM_UNAVAILABLE'
        : 'LLM_ERROR';
      this.logger.warn(
        `[${zohoMessageId}] Η κλήση στο LLM απέτυχε (${describe(error)}) — NEEDS_REVIEW/${reason}.`,
      );
      return needsReview(reason, describe(error));
    }

    const outcome: CallOutcome = {
      // **Το ίδιο αντικείμενο** που δόθηκε στο `client.complete`, ποτέ δεύτερο
      // χτίσιμο του prompt: μια δεύτερη κλήση στο `buildClassificationPrompt`
      // θα παρήγαγε άλλον nonce και το audit θα έδειχνε κείμενο που δεν
      // στάλθηκε ποτέ.
      sentPrompt: prompt.user,
      rawResponse: asString(completion?.raw),
      parsedResult: null,
      model: asString(completion?.model),
      inputTokens: asNumber(completion?.usage?.promptTokens),
      outputTokens: asNumber(completion?.usage?.completionTokens),
      latencyMs: asNumber(completion?.latencyMs, Date.now() - startedAt),
    };

    const parsed = parseClassification(
      outcome.rawResponse,
      departments,
      skippedRules,
      priorities,
    );

    if (!parsed.ok) {
      // Απόφαση: schema-miss / άκυρο JSON **μετράει** ως αποτυχία για το
      // breaker. Μοντέλο που παράγει σταθερά άκυρο JSON είναι εξίσου
      // άχρηστο με μοντέλο που δεν απαντά, και κάθε τέτοια κλήση χρεώνεται
      // κανονικά. Ο μετρητής μηδενίζεται με την πρώτη έγκυρη απάντηση.
      this.breaker.recordFailure();
      await this.writeAudit(
        zohoMessageId,
        redactedText,
        outcome,
        settingsVersion,
      );
      this.logger.warn(
        `[${zohoMessageId}] Η απάντηση του LLM δεν πέρασε το schema (${parsed.detail}) — NEEDS_REVIEW.`,
      );
      return needsReview('LLM_INVALID_OUTPUT', parsed.detail);
    }

    // Έγκυρη απάντηση: το κύκλωμα είναι υγιές, ανεξάρτητα από το τι λέει η
    // ταξινόμηση. Χαμηλό confidence είναι σωστή δουλειά του μοντέλου.
    this.breaker.recordSuccess();
    outcome.parsedResult = parsed.value;
    await this.writeAudit(
      zohoMessageId,
      redactedText,
      outcome,
      settingsVersion,
    );

    return this.decide(zohoMessageId, parsed.value, outcome, settings);
  }

  private decide(
    zohoMessageId: string,
    classification: ClassificationResult,
    outcome: CallOutcome,
    settings: ConfidenceThresholds,
  ): Decision {
    const decision = decideFromClassification(classification, settings);

    this.logger.log(
      `[${zohoMessageId}] LLM → ${decision.kind} ` +
        `(isSupportRequest=${classification.isSupportRequest}, ` +
        `confidence=${classification.confidence}, tokens=${outcome.inputTokens}/${outcome.outputTokens}, ` +
        `latencyMs=${outcome.latencyMs})`,
    );

    return decision;
  }

  /**
   * Το audit δεν μπλοκάρει ποτέ την απόφαση: αποτυχία εγγραφής είναι
   * `error` στο log και τίποτε άλλο.
   */
  private async writeAudit(
    zohoMessageId: string,
    redactedInput: string,
    outcome: CallOutcome,
    settingsVersion: number,
  ): Promise<void> {
    const record: AuditRecord = {
      zohoMessageId,
      redactedInput,
      sentPrompt: outcome.sentPrompt,
      rawResponse: outcome.rawResponse,
      parsedResult: outcome.parsedResult,
      model: outcome.model,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      latencyMs: outcome.latencyMs,
      promptVersion: PROMPT_VERSION,
      settingsVersion,
    };

    // Μόνο όταν υπήρξε πραγματική κλήση: με τον breaker ανοιχτό το `model`
    // είναι κενό και μια εγγραφή με μηδενικά θα αλλοίωνε το histogram.
    if (outcome.model !== '') {
      this.metrics.recordLlm(
        outcome.model,
        outcome.latencyMs,
        outcome.inputTokens,
        outcome.outputTokens,
      );
    }

    try {
      await this.auditRepository.append(record);
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Η εγγραφή στο classification_audit απέτυχε (${describe(error)}) — ` +
          'η απόφαση προχωρά κανονικά.',
      );
    }
  }

  private messageId(ctx: PipelineContext | undefined | null): string {
    return typeof ctx?.zohoMessageId === 'string'
      ? ctx.zohoMessageId
      : 'unknown';
  }
}

/**
 * Το υποσύνολο των ρυθμίσεων που κρίνει αν μια ταξινόμηση είναι αρκετά βέβαιη.
 *
 * Μαζί με τα κατώφλια ταξιδεύει και η λίστα τμημάτων: χωρίς αυτήν η συνάρτηση
 * δεν μπορεί να ξέρει αν το `departmentConfidence` έπρεπε καν να ζητηθεί.
 */
export type ConfidenceThresholds = Pick<
  SettingsSnapshot,
  | 'llmSupportConfidenceThreshold'
  | 'llmNotSupportConfidenceThreshold'
  | 'llmDepartmentConfidenceThreshold'
  | 'llmSkippedRuleConfidenceThreshold'
  | 'zohoDeskDepartments'
  | 'zohoMailSkippedRules'
>;

/**
 * Ταξινόμηση → απόφαση. **Καθαρή συνάρτηση** και εξαγόμενη επίτηδες: την
 * καλεί και το `llm` stage όταν επαναχρησιμοποιεί αποθηκευμένη ταξινόμηση σε
 * επανάληψη. Δύο αντίγραφα αυτού του κανόνα θα σήμαιναν ότι μια επανάληψη
 * μπορεί να αποφασίσει αλλιώς από την αρχική προσπάθεια — ακριβώς το είδος
 * σφάλματος που η επαναχρησιμοποίηση υπάρχει για να κλείσει.
 */
export function decideFromClassification(
  classification: ClassificationResult,
  thresholds: ConfidenceThresholds,
): Decision {
  const threshold = classification.isSupportRequest
    ? readThreshold(() => thresholds.llmSupportConfidenceThreshold)
    : readThreshold(() => thresholds.llmNotSupportConfidenceThreshold);

  // Άκυρο/άγνωστο κατώφλι → η σύγκριση αποτυγχάνει και η απόφαση πέφτει σε
  // NEEDS_REVIEW. Καμία σταθερή τιμή δεν μπαίνει στη θέση του env var.
  const confident =
    threshold !== null && classification.confidence >= threshold;

  if (!confident) {
    return needsReview(
      'LOW_CONFIDENCE',
      `confidence=${classification.confidence}`,
    );
  }

  if (!classification.isSupportRequest) {
    return decideSkip(classification, thresholds);
  }

  return decideDepartment(classification, thresholds);
}

/**
 * Το SKIP παίρνει το κλειδί του κανόνα τακτοποίησης **μόνο** όταν το μοντέλο
 * ταίριαξε κανόνα με αρκετή βεβαιότητα (D28). Σε κάθε άλλη περίπτωση —καμία
 * ρύθμιση, `none`, χαμηλή ή άκυρη βεβαιότητα, κατώφλι που λείπει— η απόφαση
 * είναι το ίδιο ακριβώς SKIP που θα ήταν και πριν το T64.
 *
 * **Ποτέ `NEEDS_REVIEW` εξαιτίας του ταιριάσματος**: η απόφαση «δεν είναι
 * ticket» έχει ήδη περάσει το δικό της, αυστηρότερο κατώφλι· εδώ
 * αμφισβητείται μόνο το συρτάρι, και το λάθος συρτάρι διορθώνεται με ένα κλικ.
 */
function decideSkip(
  classification: ClassificationResult,
  thresholds: ConfidenceThresholds,
): Decision {
  const skip: Decision = { kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' };

  // Καμία ρύθμιση κανόνων → η συμπεριφορά που ίσχυε πριν το T64: όλα τα SKIPPED
  // ακολουθούν την προεπιλεγμένη έκβαση.
  if (readSkippedRules(thresholds).length === 0) {
    return skip;
  }

  const key = classification.skippedRule;

  if (typeof key !== 'string' || key === '' || key === SKIPPED_RULE_NONE) {
    return skip;
  }

  const threshold = readThreshold(
    () => thresholds.llmSkippedRuleConfidenceThreshold,
  );
  const confidence = classification.skippedRuleConfidence;

  // Fail-safe στο μοτίβο των άλλων κατωφλιών: άκυρο ή απόν κατώφλι σημαίνει
  // «δεν ξέρουμε», και το «δεν ξέρουμε» εδώ είναι η προεπιλεγμένη έκβαση.
  const confident =
    threshold !== null &&
    typeof confidence === 'number' &&
    Number.isFinite(confidence) &&
    confidence >= threshold;

  return confident
    ? { kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST', skippedRuleKey: key }
    : skip;
}

/**
 * Ο έλεγχος τμήματος τρέχει **μόνο** στο μονοπάτι που θα κατέληγε σε
 * `CREATE_TICKET`: σε μήνυμα που δεν γίνεται ticket, το ποιο τμήμα θα το
 * χειριζόταν δεν έχει καμία συνέπεια.
 */
function decideDepartment(
  classification: ClassificationResult,
  thresholds: ConfidenceThresholds,
): Decision {
  const departments = readDepartments(thresholds);

  // Καμία ρύθμιση τμημάτων → η συμπεριφορά που ίσχυε πριν το T38: το ticket
  // παίρνει το `zohoDeskDefaultDepartmentId`.
  if (departments.length === 0) {
    return { kind: 'CREATE_TICKET', classification };
  }

  const threshold = readThreshold(
    () => thresholds.llmDepartmentConfidenceThreshold,
  );
  const confidence = classification.departmentConfidence;

  // Άκυρο/απόν κατώφλι → NEEDS_REVIEW, ακριβώς όπως στα άλλα δύο κατώφλια.
  // Fail-safe: καμία σταθερή τιμή δεν μπαίνει στη θέση της ρύθμισης.
  const confident =
    threshold !== null &&
    typeof confidence === 'number' &&
    Number.isFinite(confidence) &&
    confidence >= threshold;

  // Το detail κρατά μόνο τιμή βεβαιότητας και `key` — ποτέ περιεχόμενο email.
  return confident
    ? { kind: 'CREATE_TICKET', classification }
    : needsReview(
        'LOW_DEPARTMENT_CONFIDENCE',
        `departmentConfidence=${confidence} department=${classification.department}`,
      );
}

/**
 * Η λίστα τμημάτων του snapshot, ή κενή λίστα.
 *
 * Κενή σημαίνει «όπως πριν το T38»: κανένα πεδίο τμήματος στο συμβόλαιο και
 * καμία επιπλέον κρίση. Δεν είναι σιωπηλή διέλευση — απλώς η προεπιλεγμένη
 * διαμόρφωση, στην οποία το ticket παίρνει το `zohoDeskDefaultDepartmentId`.
 * Η ανάγνωση είναι αμυντική επειδή ο classifier δεν πετά ποτέ.
 */
function readDepartments(settings: {
  zohoDeskDepartments?: readonly DepartmentMapping[];
}): readonly DepartmentMapping[] {
  try {
    const value = settings?.zohoDeskDepartments;
    return Array.isArray(value) ? (value as readonly DepartmentMapping[]) : [];
  } catch {
    return [];
  }
}

/**
 * Η λίστα κανόνων τακτοποίησης του snapshot, ή κενή λίστα (D28).
 *
 * Ίδια αμυντική ανάγνωση με τα τμήματα, για τον ίδιο λόγο: ο classifier δεν
 * πετά ποτέ, ούτε καν όταν το snapshot είναι φθαρμένο.
 */
function readSkippedRules(settings: {
  zohoMailSkippedRules?: readonly SkippedRule[];
}): readonly SkippedRule[] {
  try {
    const value = settings?.zohoMailSkippedRules;
    return Array.isArray(value) ? (value as readonly SkippedRule[]) : [];
  } catch {
    return [];
  }
}

/**
 * Η λίστα προτεραιοτήτων του snapshot, ή κενή λίστα (D31).
 *
 * Κενή σημαίνει «όπως πριν το T77»: το enum που βλέπει το μοντέλο είναι το
 * `CLASSIFICATION_PRIORITIES` του D13. Ίδια αμυντική ανάγνωση με τις άλλες δύο
 * λίστες, για τον ίδιο λόγο: ο classifier δεν πετά ποτέ.
 */
function readPriorities(settings: {
  zohoDeskPriorities?: readonly PriorityMapping[];
}): readonly PriorityMapping[] {
  try {
    const value = settings?.zohoDeskPriorities;
    return Array.isArray(value) ? (value as readonly PriorityMapping[]) : [];
  } catch {
    return [];
  }
}

/** `null` σημαίνει «δεν υπάρχει αξιοποιήσιμο κατώφλι». */
function readThreshold(read: () => number | undefined): number | null {
  try {
    const value = read();
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function needsReview(reason: NeedsReviewReason, detail?: string): Decision {
  return detail === undefined
    ? { kind: 'NEEDS_REVIEW', reason }
    : { kind: 'NEEDS_REVIEW', reason, detail };
}

export type ParseResult =
  { ok: true; value: ClassificationResult } | { ok: false; detail: string };

/**
 * Το `detail` κρατά μόνο κωδικούς και ονόματα πεδίων — ποτέ τιμές από την
 * απάντηση, που μπορεί να περιέχουν περιεχόμενο του email.
 *
 * Εξαγόμενη για τον ίδιο λόγο με το {@link decideFromClassification}: το
 * replay lab (D34, T88) κρίνει την απάντηση του υποψήφιου μοντέλου με **το
 * ίδιο** parsing και το ίδιο schema. Δεύτερο αντίγραφο θα σήμαινε ότι το
 * πείραμα δέχεται ή απορρίπτει απαντήσεις που η παραγωγή θα έκρινε αλλιώς —
 * δηλαδή θα μετρούσε άλλο σύστημα.
 */
export function parseClassification(
  raw: string,
  departments: readonly DepartmentMapping[],
  skippedRules: readonly SkippedRule[],
  priorities: readonly PriorityMapping[],
): ParseResult {
  let json: unknown;

  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, detail: 'invalid_json' };
  }

  const result = buildClassificationSchema(
    departments,
    skippedRules,
    priorities,
  ).safeParse(json);

  if (!result.success) {
    const fields = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}:${issue.code}`)
      .slice(0, 5)
      .join(',');
    return { ok: false, detail: `schema_miss ${fields}` };
  }

  return { ok: true, value: result.data };
}

/** Timeout → `LLM_UNAVAILABLE` (D10)· κάθε άλλο σφάλμα → `LLM_ERROR`. */
function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  const code = (error as { code?: unknown } | null)?.code;
  const candidates = [name, code].filter(
    (value): value is string => typeof value === 'string',
  );

  return candidates.some(
    (value) =>
      value.toLowerCase().includes('timeout') ||
      value === 'AbortError' ||
      value === 'ETIMEDOUT',
  );
}

/**
 * `0` όταν το context είναι σπασμένο/κενό — τα «δεν πετάει ποτέ» tests
 * περνούν context χωρίς `settings`, και το audit δεν επιτρέπεται να πετάξει
 * γι' αυτό. `0` είναι ήδη το σημασιολογικό «καμία γνωστή έκδοση ρυθμίσεων»
 * (ίδια σύμβαση με το `SettingsSnapshot.version` πριν υπάρξει καμία εγγραφή).
 */
function settingsVersionOf(ctx: PipelineContext | undefined | null): number {
  const version = ctx?.settings?.version;
  return typeof version === 'number' && Number.isFinite(version) ? version : 0;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά περιεχόμενο απάντησης. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
