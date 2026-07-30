import { RuleOutcome } from '../../classification/rules/rule-engine.service';
import { ProcessedMessageStatus } from '../../persistence/schemas/processed-message.schema';
import {
  Decision,
  DecisionKind,
  DecisionPath,
  NeedsReviewReason,
} from '../pipeline.types';

/**
 * Το `decide` **δεν είναι κλάση**, και αυτό είναι σκόπιμο.
 *
 * Το T20 επιστρέφει ήδη έτοιμο `Decision`, οπότε δεν μένει «απόφαση» να ληφθεί:
 * μένουν τρεις καθαρές μεταφράσεις, χωρίς I/O και χωρίς κατάσταση —
 * `RuleOutcome` → `Decision`, `Decision` → `DecisionPath`, `DecisionKind` →
 * `status` του `processed_messages`. Ένα `@Injectable()` γύρω από τρεις pure
 * συναρτήσεις θα ήταν κενό κέλυφος που απαιτεί DI για να τεσταριστεί, γι' αυτό
 * το stage υπάρχει ως module συναρτήσεων και το καλούν όποια stages το
 * χρειάζονται (`rule`, `llm`, `finalize`).
 */

/** Απόφαση **μαζί** με το μονοπάτι που την παρήγαγε — ταξιδεύουν πάντα μαζί. */
export interface DecisionOutcome {
  readonly decision: Decision;
  readonly decisionPath: DecisionPath;
}

/**
 * Οι λόγοι `NEEDS_REVIEW` στους οποίους **το μοντέλο δεν έκρινε ποτέ**: είτε
 * δεν κλήθηκε (κλειστό κύκλωμα, κενό κείμενο) είτε η απάντησή του δεν ήταν
 * αξιοποιήσιμη. Αυτοί —και μόνο αυτοί— είναι `FALLBACK`.
 *
 * Το `LOW_CONFIDENCE` λείπει σκόπιμα: είναι **κρίση** του μοντέλου, όχι
 * αστοχία του. Αν μετρούσε ως fallback, η αναφορά δεν θα μπορούσε να
 * ξεχωρίσει «το LLM δεν δούλεψε» από «το LLM δούλεψε και δίστασε» — δύο
 * καταστάσεις με εντελώς διαφορετική ενέργεια από τον άνθρωπο.
 *
 * Για τον ίδιο λόγο λείπει και το `LOW_DEPARTMENT_CONFIDENCE` (D20): το
 * μοντέλο απάντησε κανονικά και δίστασε ως προς το τμήμα — `decisionPath: 'LLM'`.
 *
 * Το `CONTENT_BLOCKED_SENSITIVE` (T59) ανήκει εδώ με το ίδιο σκεπτικό των
 * `CONTENT_UNAVAILABLE` / `CONTENT_EMPTY`: ο redactor έκρινε fail-closed ότι το
 * κείμενο δεν επιτρέπεται να φύγει, άρα **δεν υπήρξε ποτέ κλήση** στο μοντέλο.
 */
export const FALLBACK_REASONS: readonly NeedsReviewReason[] = [
  'LLM_UNAVAILABLE',
  'LLM_ERROR',
  'LLM_INVALID_OUTPUT',
  'CONTENT_UNAVAILABLE',
  'CONTENT_EMPTY',
  'CONTENT_BLOCKED_SENSITIVE',
];

/**
 * Το `decisionPath` δεν το θέτει ο rule engine (δεν του ανήκει το context) —
 * προκύπτει εδώ από το είδος της απόφασης: αντιστοίχιση thread είναι
 * `THREAD_MATCH`, οτιδήποτε άλλο έκοψε ο engine είναι `RULE`.
 */
export function decideFromRule(outcome: RuleOutcome): DecisionOutcome {
  return {
    decision: outcome,
    decisionPath: outcome.kind === 'APPEND_TO_TICKET' ? 'THREAD_MATCH' : 'RULE',
  };
}

/**
 * Ο classifier δεν πετά ποτέ (T20): κάθε αστοχία φτάνει εδώ ως `NEEDS_REVIEW`
 * με κωδικό. Ο κωδικός —όχι το είδος της απόφασης— κρίνει αν το μονοπάτι ήταν
 * πραγματική κρίση μοντέλου (`LLM`) ή fallback.
 */
export function decideFromLlm(decision: Decision): DecisionOutcome {
  const isFallback =
    decision.kind === 'NEEDS_REVIEW' &&
    FALLBACK_REASONS.includes(decision.reason);

  return { decision, decisionPath: isFallback ? 'FALLBACK' : 'LLM' };
}

/**
 * Απόφαση → τελικό `status` του `processed_messages`.
 *
 * Το `CLASSIFIED` του enum **δεν** χρησιμοποιείται από την pipeline: θα ήταν
 * ενδιάμεση εγγραφή ανάμεσα στο `CLAIMED` και στο τελικό status, δηλαδή ένα
 * επιπλέον round-trip στη Mongo που δεν απαντά σε καμία ερώτηση — το
 * `decisionPath` λέει ήδη ποιος έκρινε. Το `FAILED` επίσης λείπει: μπαίνει
 * μόνο μετά την εξάντληση των retries (T14/BullMQ), ποτέ ως έκβαση απόφασης.
 */
export function statusFor(kind: DecisionKind): ProcessedMessageStatus {
  switch (kind) {
    case 'CREATE_TICKET':
      return 'TICKETED';
    case 'APPEND_TO_TICKET':
      return 'APPENDED';
    case 'NEEDS_REVIEW':
      return 'NEEDS_REVIEW';
    case 'SKIP':
      return 'SKIPPED';
    default:
      return assertNever(kind);
  }
}

/** Εξαντλητικός έλεγχος: νέο `kind` → σφάλμα μεταγλώττισης, όχι σιωπηλό bug. */
function assertNever(kind: never): never {
  throw new Error(`Άγνωστο είδος απόφασης: ${JSON.stringify(kind)}`);
}
