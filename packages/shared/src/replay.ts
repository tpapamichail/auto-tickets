/**
 * Το replay lab (D34, T86): backtest ενός υποψήφιου prompt/μοντέλου/κατωφλιών
 * πάνω σε ιστορικά `classification_audit` records με μη κενό `sentPrompt`.
 *
 * Κανόνας wire contract: ημερομηνίες ως ISO strings, τίποτα που να μην
 * επιβιώνει από `JSON.stringify` — ίδιος κανόνας με το `admin.ts`. Πηγή
 * αλήθειας για τα Mongo σχήματα παραμένει το `apps/api` (T86)· εδώ ζουν μόνο
 * οι τύποι που διαπερνούν το wire.
 */

import type {
  ClassificationResult,
  DecisionKind,
  DecisionPath,
  NeedsReviewReason,
  PersistedDecisionPath,
  ProcessedMessageStatus,
  SkipReason,
} from './message';
import type { DepartmentMapping, PriorityMapping, SkippedRule } from './settings';

// ── Κατάσταση ενός run ──────────────────────────────────────────

/**
 * `PENDING → RUNNING → DONE | FAILED` (D34) — ένα run δεν τρέχει δύο φορές.
 * Η μετάβαση είναι το κλείδωμα στο repository (T86), όχι απλή ενημέρωση.
 */
export const REPLAY_RUN_STATUSES = [
  'PENDING',
  'RUNNING',
  'DONE',
  'FAILED',
] as const;

export type ReplayRunStatus = (typeof REPLAY_RUN_STATUSES)[number];

// ── Candidate config (D34) ──────────────────────────────────────

/**
 * Οι overrides του πειράματος πάνω στις τρέχουσες ρυθμίσεις — **δεν** είναι
 * ρύθμιση του συστήματος (δεν περνά ποτέ από το `SETTINGS_DEFINITION`, δεν
 * εμφανίζεται στη φόρμα ρυθμίσεων). Ό,τι λείπει σημαίνει «η τρέχουσα τιμή» —
 * ίδια σημασιολογία per-key με το `PUT /admin/settings` (D19).
 *
 * Οι τρεις λίστες είναι οι ίδιες ρυθμίσεις δεδομένων του D20/D28/D31
 * (τμήματα, κανόνες τακτοποίησης SKIPPED, προτεραιότητες) — το πείραμα μπορεί
 * να δοκιμάσει διαφορετική λίστα χωρίς να αγγίξει την παραγωγή.
 */
export interface ReplayCandidateConfig {
  readonly model?: string;
  readonly temperature?: number;
  readonly llmSupportConfidenceThreshold?: number;
  readonly llmNotSupportConfidenceThreshold?: number;
  readonly llmDepartmentConfidenceThreshold?: number;
  readonly llmSkippedRuleConfidenceThreshold?: number;
  readonly zohoDeskDepartments?: readonly DepartmentMapping[];
  readonly zohoMailSkippedRules?: readonly SkippedRule[];
  readonly zohoDeskPriorities?: readonly PriorityMapping[];
}

/**
 * Το candidate config **όπως επιλύθηκε** — πλήρες snapshot των τιμών που
 * ίσχυσαν στο run, όχι μόνο τα overrides που έστειλε ο χειριστής. Αυτό γράφει
 * ο `ReplayRun`, ώστε ένα run παλιό μηνών να παραμένει αυτο-περιγραφόμενο
 * ακόμη κι αν οι τρέχουσες ρυθμίσεις έχουν αλλάξει από τότε.
 */
export type ResolvedReplayCandidateConfig = Required<ReplayCandidateConfig>;

// ── Το run ───────────────────────────────────────────────────────

/**
 * Τα φίλτρα corpus ενός run — ποια `classification_audit` records
 * θεωρούνται υποψήφια. Το `limit` είναι πάντα παρόν: η προεπιλογή/hard cap
 * (`REPLAY_MAX_MESSAGES`, D34) το γεμίζει όταν ο χειριστής δεν το δίνει.
 */
export interface ReplayRunFilters {
  /** ISO — κάτω όριο του `receivedTime` του μηνύματος (συμπεριληπτικά). */
  readonly from?: string;
  /** ISO — άνω όριο του `receivedTime` του μηνύματος (συμπεριληπτικά). */
  readonly to?: string;
  readonly status?: ProcessedMessageStatus;
  readonly decisionPath?: DecisionPath;
  readonly limit: number;
}

/**
 * Ωμοί μετρητές του run — τι βρήκε, τι ήταν αναπαράξιμο, τι έτρεξε.
 *
 * `matched` — πόσα ταίριαξαν στα φίλτρα corpus.
 * `eligible` / `ineligible` — πόσα από τα `matched` έχουν (δεν έχουν) μη κενό
 * `sentPrompt` — τα μη αναπαράξιμα **μετρώνται**, ποτέ σιωπηλή παράλειψη
 * (D34).
 * `processed` — πόσα έτρεξαν μέχρι στιγμής (progress ενός `RUNNING` run).
 * `changed` — πόσα από τα `processed` έδωσαν διαφορετική απόφαση.
 * `failed` — πόσα απέτυχαν στο ίδιο το πείραμα (π.χ. `SCHEMA_MISMATCH`,
 * breaker ανοιχτός).
 */
export interface ReplayRunCounters {
  readonly matched: number;
  readonly eligible: number;
  readonly ineligible: number;
  readonly processed: number;
  readonly changed: number;
  readonly failed: number;
}

/**
 * Το πείραμα, όπως ταξιδεύει στο wire — μία εγγραφή του `replay_runs` (D34).
 *
 * `promptVersion`/`settingsVersion` είναι της **παραγωγής**, τη στιγμή που
 * ξεκίνησε το run — όχι του candidate config, που ζει στο `candidateConfig`.
 * Χρειάζονται ώστε μια ανάγνωση μηνών μετά να ξέρει τι ίσχυε τότε (D34, «το
 * τίμημα»: οι συγκρίσεις across `PROMPT_VERSION` δεν είναι ελεγχόμενο
 * πείραμα, αλλά η ανάγνωση πρέπει να ξέρει τι συγκρίνει).
 */
export interface ReplayRun {
  readonly id: string;
  readonly filters: ReplayRunFilters;
  readonly candidateConfig: ResolvedReplayCandidateConfig;
  readonly counters: ReplayRunCounters;
  readonly status: ReplayRunStatus;
  /** Μόνο σε `FAILED` — γιατί σταμάτησε το ίδιο το run (όχι ένα μήνυμα). */
  readonly error?: string;
  readonly promptVersion: string;
  readonly settingsVersion: number;
  /** ISO. */
  readonly createdAt: string;
  /** ISO. */
  readonly updatedAt: string;
}

// ── Το αποτέλεσμα ανά μήνυμα ────────────────────────────────────

/**
 * Το αποτέλεσμα του pure `decide` πάνω στα candidate κατώφλια — τι θα γινόταν
 * το μήνυμα, χωρίς act/finalize (D34: classification-only, καμία εγγραφή
 * προς Zoho ποτέ φτάνει από το replay).
 */
export interface ReplayDecideOutcome {
  readonly kind: DecisionKind;
  readonly reason?: NeedsReviewReason | SkipReason;
}

/**
 * Η **παλιά** απόφαση, όπως γράφτηκε τότε: η ταξινόμηση του `classification_audit`
 * (`null` όταν εκείνη η κλήση δεν παρήγαγε ποτέ έγκυρο αποτέλεσμα) συν το
 * τελικό status/decisionPath που έχει σήμερα το `processed_messages`.
 */
export interface ReplayOldDecision {
  readonly classification: ClassificationResult | null;
  readonly status: ProcessedMessageStatus;
  readonly decisionPath: PersistedDecisionPath;
}

/**
 * Η **νέα** κρίση: η ταξινόμηση του candidate μοντέλου συν το αποτέλεσμα του
 * pure decide πάνω στα candidate κατώφλια. `undefined` όταν το μήνυμα
 * απέτυχε πριν φτάσει ποτέ σε ταξινόμηση (δες `ReplayResult.error`).
 */
export interface ReplayNewDecision {
  readonly classification: ClassificationResult;
  readonly outcome: ReplayDecideOutcome;
}

export interface ReplayUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Μία γραμμή του `replay_results` (D34) — ένα μήνυμα, η σύγκριση τότε/τώρα.
 *
 * **Δεν** κουβαλά `sentPrompt`: το `auditId`/`zohoMessageId` δείχνουν στο
 * audit record που ήδη το έχει· καμία τρίτη μόνιμη αποθήκη λογοκριμένου
 * κειμένου (D34, «καμία εγγραφή προς Zoho», κενό 1 του D25).
 */
export interface ReplayResult {
  readonly id: string;
  readonly runId: string;
  readonly auditId: string;
  readonly zohoMessageId: string;
  readonly oldDecision: ReplayOldDecision;
  /** `null` όταν το μήνυμα απέτυχε στο πείραμα — δες `error`. */
  readonly newDecision: ReplayNewDecision | null;
  readonly changed: boolean;
  /**
   * Ποια πεδία διαφέρουν — π.χ. `['category', 'decision.kind']`. Κενό όταν
   * `changed` είναι `false` ή όταν το μήνυμα απέτυχε (`newDecision: null`).
   */
  readonly changedFields: readonly string[];
  /** `null` όταν δεν έγινε ποτέ κλήση (π.χ. breaker ανοιχτός). */
  readonly usage: ReplayUsage | null;
  /** Κωδικός, όχι ελεύθερο κείμενο — π.χ. `SCHEMA_MISMATCH`. */
  readonly error?: string;
  /** ISO. */
  readonly createdAt: string;
}

// ── DTOs των admin endpoints (T89) ──────────────────────────────

/**
 * Το σώμα κοινό στο `POST /admin/replay/preview` και στο `POST
 * /admin/replay`: τα ίδια φίλτρα και overrides, πριν και μετά την απόφαση να
 * ξεκινήσει το run. Το `limit` είναι προαιρετικό εδώ — το api εφαρμόζει το
 * hard cap (`REPLAY_MAX_MESSAGES`, D34) όταν λείπει.
 */
export interface ReplayRunRequest {
  readonly filters: Omit<ReplayRunFilters, 'limit'> & { readonly limit?: number };
  readonly overrides: ReplayCandidateConfig;
}

/** Ό,τι επιστρέφει το `POST /admin/replay/preview` (D34, «κόστος ορατό»). */
export interface ReplayPreviewResponse {
  readonly matched: number;
  readonly eligible: number;
  readonly ineligible: number;
  readonly tokenEstimate: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

export const REPLAY_RUN_LIST_DEFAULT_PAGE_SIZE = 25;
export const REPLAY_RUN_LIST_MAX_PAGE_SIZE = 100;

export interface ReplayRunListQuery {
  readonly page?: number;
  readonly pageSize?: number;
}

/** Ό,τι επιστρέφει το `GET /admin/replay` — φθίνουσα κατά `createdAt`. */
export interface ReplayRunListView {
  readonly items: readonly ReplayRun[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** Ό,τι επιστρέφει το `GET /admin/replay/:id`. */
export type ReplayRunDetailView = ReplayRun;

export const REPLAY_RESULTS_DEFAULT_PAGE_SIZE = 25;
export const REPLAY_RESULTS_MAX_PAGE_SIZE = 100;

/** `all` σημαίνει «χωρίς φίλτρο» — όχι απουσία παραμέτρου. */
export type ReplayResultsChangedFilter = 'true' | 'false' | 'all';

export interface ReplayResultsQuery {
  readonly changed?: ReplayResultsChangedFilter;
  readonly page?: number;
  readonly pageSize?: number;
}

/**
 * Τα στοιχεία του μηνύματος που συνοδεύουν μια γραμμή αποτελέσματος (T89).
 *
 * Είναι **ανάγνωση** από το read-model των `processed_messages` (D23), όχι
 * αντίγραφο: το `replay_results` δεν τα αποθηκεύει. Υπάρχουν επειδή μια λίστα
 * diffs με σκέτα `zohoMessageId` δεν διαβάζεται από άνθρωπο — και η
 * εναλλακτική θα ήταν το UI να κάνει μία κλήση ανά γραμμή.
 *
 * `null` σε ολόκληρο το `message` όταν το μήνυμα δεν υπάρχει πια στο
 * read-model — ρητό «δεν βρέθηκε», ποτέ κενά πεδία που μοιάζουν με άδειο θέμα.
 */
export interface ReplayResultMessage {
  readonly subject: string;
  readonly fromAddress: string;
  /** ISO, ή `null` όταν το μήνυμα δεν κουβαλά χρόνο παραλαβής. */
  readonly receivedTime: string | null;
}

/** Μία γραμμή του `GET /admin/replay/:id/results` — το diff με το μήνυμά του. */
export interface ReplayResultView extends ReplayResult {
  readonly message: ReplayResultMessage | null;
}

/** Ό,τι επιστρέφει το `GET /admin/replay/:id/results`. */
export interface ReplayResultsView {
  readonly items: readonly ReplayResultView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}
