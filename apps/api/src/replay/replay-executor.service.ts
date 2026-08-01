import { Injectable, Logger } from '@nestjs/common';
import type {
  ClassificationResult,
  DecisionKind,
  ProcessedMessageStatus,
  ResolvedReplayCandidateConfig,
} from '@auto-tickets/shared';

import {
  CLASSIFICATION_SCHEMA_NAME,
  buildClassificationJsonSchema,
} from '../classification/llm/classification.schema';
import {
  decideFromClassification,
  parseClassification,
} from '../classification/llm/classifier.service';
import type { ConfidenceThresholds } from '../classification/llm/classifier.service';
import { CircuitBreaker } from '../classification/llm/circuit-breaker';
import { OpenRouterClient } from '../classification/llm/openrouter.client';
import type { CompletionResult } from '../classification/llm/openrouter.client';
import { buildSystemPrompt } from '../classification/llm/prompt';
import type { ReplayCorpusEntry } from '../persistence/repositories/classification-audit.repository';
import type {
  InsertReplayDecideOutcome,
  InsertReplayUsage,
} from '../persistence/repositories/replay-result.repository';
import type { Decision } from '../processing/pipeline.types';
import type {
  ReplayExecution,
  ReplayExecutionRequest,
  ReplayExecutor,
} from './replay-executor.token';

/**
 * Οι κωδικοί σφάλματος ενός μηνύματος του πειράματος. **Κωδικοί, ποτέ
 * ελεύθερο κείμενο**: ένα `error.message` μπορεί να κουβαλά περιεχόμενο email
 * ή απάντησης (καθολικός κανόνας).
 */
export const REPLAY_ERROR_SCHEMA_MISMATCH = 'SCHEMA_MISMATCH';
export const REPLAY_ERROR_CALL_FAILED = 'CALL_FAILED';
export const REPLAY_ERROR_CIRCUIT_OPEN = 'CIRCUIT_OPEN';

/**
 * Τα κατώφλια του **δικού** breaker του replay είναι σταθερές και όχι
 * ρυθμίσεις: οι ρυθμίσεις `llmCircuitBreaker*` περιγράφουν πόσο ανεκτικό
 * θέλουμε το ζωντανό pipeline απέναντι σε πάροχο που πέφτει. Το πείραμα έχει
 * αντίστροφο στόχο — να **σταματήσει γρήγορα** όταν το υποψήφιο μοντέλο δεν
 * απαντά, αντί να χρεώσει 500 timeouts στη σειρά (D34).
 */
export const REPLAY_CIRCUIT_BREAKER_FAILURES = 5;

/**
 * Πρακτικά «μέχρι το τέλος αυτού του run»: μεγαλύτερο από κάθε λογικό run,
 * αλλά **πεπερασμένο**, ώστε ένα επόμενο πείραμα να μην κληρονομεί ανοιχτό
 * breaker από ένα χαλασμένο μοντέλο που δοκιμάστηκε νωρίτερα. Ο executor είναι
 * singleton· ένας breaker που δεν ξανακλείνει ποτέ θα δηλητηρίαζε κάθε
 * επόμενο run μέχρι το restart.
 */
export const REPLAY_CIRCUIT_BREAKER_COOLDOWN_MS = 15 * 60_000;

/**
 * Τα πεδία της ταξινόμησης που συγκρίνονται στο diff, με τη σειρά που
 * εμφανίζονται στο `changedFields`.
 *
 * **Το `confidence` λείπει επίτηδες** (D34/T88): συγκρίνεται το *αποτέλεσμα*
 * των κατωφλιών, όχι ο αριθμός. Ένα 0.93 → 0.91 με ίδια έκβαση δεν είναι
 * αλλαγή που αφορά τον χειριστή — είναι θόρυβος που θα έβαφε κόκκινο κάθε
 * γραμμή του run. Το ίδιο ισχύει για `reasoning`/`summary`/`suggestedSubject`:
 * είναι ελεύθερο κείμενο και διαφέρουν σχεδόν πάντα.
 */
const COMPARED_CLASSIFICATION_FIELDS = [
  'isSupportRequest',
  'category',
  'department',
  'priority',
  'skippedRule',
] as const;

/**
 * Ο πραγματικός executor του replay lab (D34, T88): χτίζει το system prompt
 * από το candidate snapshot, ξαναστέλνει το αποθηκευμένο `sentPrompt`
 * αυτούσιο, ξανακρίνει με το pure decide πάνω στα candidate κατώφλια και
 * επιστρέφει το diff.
 *
 * **Η απομόνωση του D34 φαίνεται στον constructor, δεν υπόσχεται σε σχόλιο:**
 * η μόνη εξάρτηση είναι ο `OpenRouterClient`. Κανένας Zoho client (καμία
 * εγγραφή προς τα έξω), κανένα `ClassificationAuditRepository` (ούτε ανάγνωση
 * του replay store — θα σύγκρινε το χθες με το χθες — ούτε εγγραφή, που θα
 * δηλητηρίαζε το replay store της παραγωγής με αποφάσεις πειράματος), κανένα
 * `ReplayResultRepository` (ο γραφέας του `replay_results` είναι ένας, ο
 * processor).
 *
 * **Καμία μετρική.** Ο `MetricsService.setCircuitBreakerOpen` περιγράφει τον
 * breaker του ζωντανού classifier· αν τον ενημέρωνε το replay, ένα χαλασμένο
 * πείραμα θα φαινόταν στα dashboards σαν διακοπή της παραγωγής. Η κατάσταση
 * του πειράματος ζει εκεί που ανήκει: στους μετρητές του `replay_runs` και
 * στους κωδικούς σφάλματος των `replay_results`.
 */
@Injectable()
export class ReplayExecutorService implements ReplayExecutor {
  private readonly logger = new Logger(ReplayExecutorService.name);

  /**
   * **Δικό του instance** (D34): οι αποτυχίες του πειράματος δεν αγγίζουν τον
   * breaker της παραγωγής, και ανοιχτός breaker παραγωγής δεν μπλοκάρει το
   * πείραμα. Ο `LlmClassifierService` κρατά τον δικό του με τον ίδιο τρόπο —
   * η κλάση δεν είναι provider ακριβώς ώστε η κατάσταση να ανήκει στον
   * ιδιοκτήτη της.
   */
  private readonly breaker = new CircuitBreaker({
    failureThreshold: () => REPLAY_CIRCUIT_BREAKER_FAILURES,
    cooldownMs: () => REPLAY_CIRCUIT_BREAKER_COOLDOWN_MS,
    logger: this.logger,
  });

  constructor(private readonly client: OpenRouterClient) {}

  async execute(request: ReplayExecutionRequest): Promise<ReplayExecution> {
    const { runId, entry, candidateConfig } = request;

    if (this.breaker.isOpen()) {
      // Γρήγορη αποτυχία: το υπόλοιπο run γράφεται `failed` με αιτία, αντί να
      // χρεωθούν εκατοντάδες timeouts σε μοντέλο που ήδη ξέρουμε ότι δεν
      // απαντά (D34).
      this.logger.warn(
        `replay message skipped runId=${runId} ` +
          `zohoMessageId=${entry.zohoMessageId} error=${REPLAY_ERROR_CIRCUIT_OPEN}`,
      );
      return failure(REPLAY_ERROR_CIRCUIT_OPEN, null);
    }

    const departments = candidateConfig.zohoDeskDepartments;
    const skippedRules = candidateConfig.zohoMailSkippedRules;
    const priorities = candidateConfig.zohoDeskPriorities;

    let completion: CompletionResult;

    try {
      completion = await this.client.complete({
        // Ο **ίδιος** builder με τον classifier, με τις λίστες του πειράματος
        // (D20/D28/D31). Δικό του prompt θα σήμαινε ότι το run μετρά άλλο
        // σύστημα από αυτό που πρόκειται να μπει στην παραγωγή.
        system: buildSystemPrompt(departments, skippedRules, priorities),
        // **Αυτούσιο** — ούτε ξαναχτίσιμο, ούτε δεύτερο redaction (D30). Ένα
        // ξαναχτίσιμο θα άλλαζε τον nonce και το πείραμα θα έστελνε κείμενο
        // που δεν στάλθηκε ποτέ.
        user: entry.sentPrompt,
        jsonSchema: buildClassificationJsonSchema(
          departments,
          skippedRules,
          priorities,
        ),
        schemaName: CLASSIFICATION_SCHEMA_NAME,
        model: candidateConfig.model,
        temperature: candidateConfig.temperature,
      });
    } catch (error) {
      this.breaker.recordFailure();
      // Καμία επανάληψη πάνω από ό,τι κάνει ήδη ο client: το replay είναι
      // πείραμα και οι αποτυχίες του είναι δεδομένα, όχι εμπόδιο.
      this.logger.warn(
        `replay message failed runId=${runId} ` +
          `zohoMessageId=${entry.zohoMessageId} ` +
          `error=${REPLAY_ERROR_CALL_FAILED} cause=${describe(error)}`,
      );
      return failure(REPLAY_ERROR_CALL_FAILED, null);
    }

    const usage: InsertReplayUsage = {
      inputTokens: completion.usage?.promptTokens ?? 0,
      outputTokens: completion.usage?.completionTokens ?? 0,
    };

    const parsed = parseClassification(
      completion.raw ?? '',
      departments,
      skippedRules,
      priorities,
    );

    if (!parsed.ok) {
      // **Αποτέλεσμα πειράματος, όχι σφάλμα** (D10): αυτό ακριβώς θα πάθαινε η
      // παραγωγή με αυτό το μοντέλο — και το run υπάρχει για να το δείξει πριν
      // συμβεί ζωντανά. Το usage μένει: η κλήση χρεώθηκε κανονικά.
      this.breaker.recordFailure();
      this.logger.warn(
        `replay message failed runId=${runId} ` +
          `zohoMessageId=${entry.zohoMessageId} ` +
          `error=${REPLAY_ERROR_SCHEMA_MISMATCH}`,
      );
      return failure(REPLAY_ERROR_SCHEMA_MISMATCH, usage);
    }

    this.breaker.recordSuccess();

    // Το decide ως **pure** επανυπολογισμός πάνω στα candidate κατώφλια —
    // χωρίς rule engine (D34: classification-only· ο rule engine θέλει headers
    // και λίστες που δεν είναι μέρος του πειράματος) και χωρίς act/finalize.
    const decision = decideFromClassification(
      parsed.value,
      thresholdsOf(candidateConfig),
    );
    const outcome = outcomeOf(decision);
    const changedFields = diff(entry, parsed.value, outcome.kind);

    return {
      newDecision: { classification: parsed.value, outcome },
      changed: changedFields.length > 0,
      changedFields,
      usage,
    };
  }
}

function failure(
  error: string,
  usage: InsertReplayUsage | null,
): ReplayExecution {
  return {
    newDecision: null,
    changed: false,
    changedFields: [],
    usage,
    error,
  };
}

/**
 * Τα κατώφλια και οι δύο λίστες που κρίνει το pure decide, από το **candidate
 * snapshot** — ποτέ από τις τρέχουσες ρυθμίσεις: το run τρέχει με ό,τι
 * δηλώθηκε όταν ξεκίνησε.
 *
 * Οι λίστες αντιγράφονται επειδή το snapshot τις δίνει `readonly` ενώ ο τύπος
 * των ρυθμίσεων όχι — αντιγραφή ρηχή, καμία μετάλλαξη πουθενά.
 */
function thresholdsOf(
  candidateConfig: ResolvedReplayCandidateConfig,
): ConfidenceThresholds {
  return {
    llmSupportConfidenceThreshold:
      candidateConfig.llmSupportConfidenceThreshold,
    llmNotSupportConfidenceThreshold:
      candidateConfig.llmNotSupportConfidenceThreshold,
    llmDepartmentConfidenceThreshold:
      candidateConfig.llmDepartmentConfidenceThreshold,
    llmSkippedRuleConfidenceThreshold:
      candidateConfig.llmSkippedRuleConfidenceThreshold,
    zohoDeskDepartments: [...candidateConfig.zohoDeskDepartments],
    zohoMailSkippedRules: [...candidateConfig.zohoMailSkippedRules],
  };
}

/**
 * `Decision` → η έκβαση όπως αποθηκεύεται. Το `CREATE_TICKET` δεν έχει λόγο
 * (και το `APPEND_TO_TICKET` δεν βγαίνει ποτέ από το decide — το αποφασίζει ο
 * rule engine, που το replay δεν τρέχει).
 */
function outcomeOf(decision: Decision): InsertReplayDecideOutcome {
  return decision.kind === 'NEEDS_REVIEW' || decision.kind === 'SKIP'
    ? { kind: decision.kind, reason: decision.reason }
    : { kind: decision.kind };
}

/**
 * Τα πεδία που διαφέρουν ανάμεσα στην αποθηκευμένη απόφαση και στη νέα.
 *
 * Δύο συνειδητές σιωπές:
 *
 * 1. **Καμία σύγκριση `decision.reason`.** Η παλιά πλευρά έχει `status` και
 *    `decisionPath`, όχι αποθηκευμένο λόγο — ένας λόγος θα έπρεπε να
 *    εφευρεθεί, και μια εφευρεμένη σύγκριση είναι χειρότερη από καμία. Ο
 *    νέος λόγος γράφεται ολόκληρος στο `newDecision.outcome`, οπότε η
 *    ανάγνωση τον βλέπει δίπλα στην παλιά έκβαση.
 * 2. **Status που δεν είναι απόφαση** (`CLAIMED`/`CLASSIFIED`/`FAILED`) δεν
 *    συγκρίνεται: το μήνυμα δεν πρόλαβε ποτέ να πάρει έκβαση, και ένα
 *    «άλλαξε» εκεί θα σήμαινε ότι το πείραμα διαφωνεί με κάτι που δεν
 *    ειπώθηκε ποτέ.
 */
function diff(
  entry: ReplayCorpusEntry,
  classification: ClassificationResult,
  newKind: DecisionKind,
): string[] {
  const fields: string[] = [];
  const old = entry.classification;

  if (old === null) {
    // Δεν υπήρξε ποτέ έγκυρη ταξινόμηση τότε (breaker, timeout, schema-miss):
    // ό,τι έβγαλε τώρα το μοντέλο είναι εξ ορισμού διαφορετικό. Ένα πεδίο και
    // όχι πέντε — δεν «άλλαξαν» πεδία, εμφανίστηκε ταξινόμηση.
    fields.push('classification');
  } else {
    for (const field of COMPARED_CLASSIFICATION_FIELDS) {
      const before = old[field];
      const after = (classification as unknown as Record<string, unknown>)[
        field
      ];

      if (!Object.is(before ?? null, after ?? null)) {
        fields.push(field);
      }
    }
  }

  const oldKind = kindOfStatus(entry.status);

  if (oldKind !== null && oldKind !== newKind) {
    fields.push('decision.kind');
  }

  return fields;
}

/**
 * Η έκβαση που **πραγματικά** πήρε το μήνυμα, όπως τη διαβάζουμε από το
 * status του `processed_messages`. `null` όταν το status δεν εκφράζει έκβαση
 * απόφασης.
 *
 * Ρητό τίμημα: όταν το `decisionPath` είναι `OPERATOR` (D33), η παλιά έκβαση
 * είναι ανθρώπινη και όχι του μοντέλου. Η σύγκριση παραμένει ειλικρινής —
 * «τι είναι γραμμένο» έναντι «τι θα έλεγε το πείραμα» — και το
 * `oldDecision.decisionPath` ταξιδεύει στο `replay_results` ώστε η ανάγνωση να
 * ξέρει τι συγκρίνει.
 */
function kindOfStatus(status: ProcessedMessageStatus): DecisionKind | null {
  switch (status) {
    case 'TICKETED':
      return 'CREATE_TICKET';
    case 'APPENDED':
      return 'APPEND_TO_TICKET';
    case 'SKIPPED':
      return 'SKIP';
    case 'NEEDS_REVIEW':
      return 'NEEDS_REVIEW';
    default:
      return null;
  }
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
