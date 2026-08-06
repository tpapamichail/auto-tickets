/**
 * Τα σχήματα των admin responses — ό,τι ταξιδεύει σήμερα ανάμεσα στο
 * `/admin/*` του api και στο UI.
 *
 * Κανόνας: **wire μορφή**. Ημερομηνίες ως ISO strings, καμία κλάση, κανένα
 * `Date`, τίποτα που να μην επιβιώνει από `JSON.stringify`.
 */

import type {
  ClassificationCategory,
  ClassificationResult,
  DecisionPath,
  NeedsReviewReason,
  OperatorAction,
  PersistedDecisionPath,
  ProcessedMessageStatus,
  SkipReason,
} from './message';
import type {
  SettingKey,
  SettingSource,
  SettingsHistoryEntry,
} from './settings';

// ── Readiness (D18) ────────────────────────────────────────────

/**
 * Τι είδους πρόβλημα εμποδίζει το σύστημα να δουλέψει.
 *
 * Το `DEPARTMENT_NOT_IN_ORG` δεν παράγεται από το readiness αλλά από το
 * validation **πριν** την αποθήκευση (T31)· ο κωδικός είναι κοινός ώστε το UI
 * να μιλά μία γλώσσα.
 */
export type ReadinessProblemCode =
  | 'MISSING_SETTING'
  | 'FOLDER_NOT_FOUND'
  | 'MODEL_UNSUPPORTED'
  | 'DEPARTMENT_NOT_IN_ORG'
  /**
   * Γραμμή της `zohoDeskPriorities` δείχνει σε τιμή που **δεν** ανήκει στο
   * picklist `priority` του org (D31). Ξεχωριστός κωδικός από το
   * `DEPARTMENT_NOT_IN_ORG` γιατί δείχνει σε άλλο πεδίο της φόρμας, και
   * παράγεται **μόνο** από το PUT: το readiness δεν ρωτά ζωντανά το Desk.
   */
  | 'PRIORITY_NOT_IN_ORG'
  /**
   * Η έκβαση ζητά κάτι που δεν είναι ρυθμισμένο: φάκελο σε `move`, ετικέτα σε
   * `label`, ή κάποιο από τα δύο σε `both` (D24). Ξεχωριστός κωδικός από το
   * `MISSING_SETTING` γιατί δεν λείπει μια **υποχρεωτική** ρύθμιση — λείπει
   * ό,τι έκανε υποχρεωτικό η επιλογή του χρήστη.
   */
  | 'DISPOSITION_TARGET_MISSING';

export interface ReadinessProblem {
  readonly code: ReadinessProblemCode;
  /**
   * Το κλειδί της ρύθμισης που φταίει — το UI το δείχνει στο σωστό πεδίο.
   * `string` και όχι `SettingKey`: το readiness γράφει και `'(άγνωστη)'` όταν
   * δεν διάβασε καθόλου ρυθμίσεις.
   */
  readonly setting: string;
  readonly detail: string;
}

// ── GET/PUT /admin/settings ────────────────────────────────────

/** Ό,τι επιστρέφουν το `GET` και το `PUT` — ένα σχήμα, μία ανάγνωση στο UI. */
export interface SettingsView {
  readonly values: Record<string, unknown>;
  readonly version: number;
  readonly resolvedFrom: Record<string, SettingSource>;
  readonly ready: boolean;
  readonly problems: readonly ReadinessProblem[];
}

/** Το σώμα του `PUT /admin/settings`. */
export interface UpdateSettingsRequest {
  /**
   * **Υποχρεωτικό**: χωρίς αυτό δύο ταυτόχρονα PUT θα έγραφαν το ένα πάνω στο
   * άλλο σιωπηλά (optimistic locking, T27).
   */
  readonly expectedVersion: number;
  /** Partial — merge πάνω στις υπάρχουσες τιμές, ποτέ replace (D17). */
  readonly values: Partial<Record<SettingKey, unknown>>;
}

/** Ένα σφάλμα validation ανά πεδίο — το UI το δείχνει δίπλα στο control. */
export interface SettingFieldError {
  readonly setting: string;
  readonly message: string;
}

/** `400` — το σώμα δεν πέρασε το zod (βήμα 1 του PUT). */
export interface SettingsValidationErrorBody {
  readonly statusCode: 400;
  readonly message: string;
  readonly errors: readonly SettingFieldError[];
}

/** `422` — σημασιολογικός έλεγχος στο υποψήφιο snapshot (βήμα 2 του PUT). */
export interface SettingsUnprocessableBody {
  readonly statusCode: 422;
  readonly problems: readonly ReadinessProblem[];
}

/** `409` — το `expectedVersion` δεν ταιριάζει (βήμα 3 του PUT). */
export interface SettingsConflictBody {
  readonly statusCode: 409;
  readonly message: string;
  readonly expectedVersion: number;
  /**
   * `null` σημαίνει ότι δεν υπάρχει καν έγγραφο ρυθμίσεων ακόμη — μόνο
   * `expectedVersion: 0` είναι αποδεκτό σε αυτή την περίπτωση.
   */
  readonly currentVersion: number | null;
}

/** Ό,τι επιστρέφει το `GET /admin/settings/history`. */
export interface SettingsHistoryView {
  readonly entries: readonly SettingsHistoryEntry[];
}

// ── GET /admin/discovery/* ─────────────────────────────────────

export interface MailAccountOption {
  readonly id: string;
  readonly name: string;
  readonly primaryEmail: string;
}

export interface MailFolderOption {
  readonly id: string;
  readonly path: string;
  readonly name: string;
}

/**
 * Ετικέτα του Zoho Mail (D24). Χωρίς `path`, σε αντίθεση με τον φάκελο: οι
 * ετικέτες δεν έχουν ιεραρχία — το όνομα είναι ολόκληρη η ταυτότητα.
 */
export interface MailLabelOption {
  readonly id: string;
  readonly name: string;
}

export interface DeskOrganizationOption {
  readonly id: string;
  readonly name: string;
  /**
   * Έχει το token πρόσβαση σε αυτό το org; Τρεις τιμές, όχι δύο:
   *
   * - `true` — η φθηνή κλήση πέτυχε, το org δουλεύει.
   * - `false` — **βέβαιο όχι**: το Desk απάντησε `403` (D14).
   * - `null` — **άγνωστο**: καμία απάντηση ή απάντηση που δεν είναι `403`. Το
   *   UI δείχνει άγνωστη προσβασιμότητα, όχι απενεργοποιημένο.
   */
  readonly accessible: boolean | null;
}

export interface DeskDepartmentOption {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

/**
 * Μια επιτρεπτή τιμή του picklist `priority` του ενεργού org (D31/T76).
 *
 * **Μόνο `value`**, χωρίς `id` και χωρίς ξεχωριστό όνομα, σε αντίθεση με το
 * `DeskDepartmentOption`: το Desk δεν δίνει ταυτότητα στην επιλογή ενός
 * picklist — η ίδια η τιμή είναι και το κλειδί και η ετικέτα, και αυτή
 * ακριβώς η συμβολοσειρά ταξιδεύει στο `zohoPriority` του `PriorityMapping`.
 */
export interface DeskPriorityOption {
  readonly value: string;
}

/**
 * Το κόστος ενός μοντέλου, **ανά εκατομμύριο tokens** — η μονάδα με την οποία
 * σκέφτεται ο άνθρωπος. Το OpenRouter τιμολογεί ανά token· η μετατροπή γίνεται
 * μία φορά, στον `DiscoveryController`.
 */
export interface LlmModelPricing {
  /** USD ανά 1.000.000 tokens εισόδου. */
  readonly promptPerMillionUsd: number;
  /** USD ανά 1.000.000 tokens εξόδου. */
  readonly completionPerMillionUsd: number;
}

export interface LlmModelOption {
  readonly id: string;
  readonly name: string;
  /** Ο έλεγχος του D10, **ορατός πριν** την επιλογή αντί για crash μετά. */
  readonly supportsStructuredOutputs: boolean;
  /**
   * `null` όταν το OpenRouter δεν δίνει (ή δίνει μη αναγνώσιμη) τιμολόγηση.
   *
   * **Ποτέ `0` ως «άγνωστο»**: το μηδέν σημαίνει δωρεάν μοντέλο και είναι
   * διαφορετική πληροφορία από «δεν ξέρουμε» — ίδιο σκεπτικό με το
   * τριών-τιμών `accessible` του `DeskOrganizationOption`.
   */
  readonly pricing: LlmModelPricing | null;
}

// ── GET /admin/shadow-report ───────────────────────────────────

/**
 * Ονόματα **αποφάσεων**, όχι statuses. Το `OTHER` μαζεύει τις ενδιάμεσες
 * καταστάσεις (`CLAIMED`, `CLASSIFIED`) ώστε τα totals να αθροίζουν πάντα στο
 * πλήθος των εγγραφών του διαστήματος.
 */
export type MappedDecision =
  | 'CREATE_TICKET'
  | 'APPEND_TO_TICKET'
  | 'NEEDS_REVIEW'
  | 'SKIP'
  | 'FAILED'
  | 'OTHER';

export interface ShadowReportTotals {
  CREATE_TICKET: number;
  APPEND_TO_TICKET: number;
  NEEDS_REVIEW: number;
  SKIP: number;
  FAILED: number;
  OTHER: number;
}

export interface ShadowReportByDecisionPath {
  RULE: number;
  THREAD_MATCH: number;
  LLM: number;
  FALLBACK: number;
}

export interface ConfidenceBucket {
  /** Ετικέτα εύρους, π.χ. `'0.7-0.8'`. */
  bucket: string;
  count: number;
}

export interface LowestConfidenceEntry {
  zohoMessageId: string;
  subject: string;
  confidence: number;
  decision: MappedDecision;
}

export interface ShadowReport {
  /** ISO strings — τα `from`/`to` του query, επιλυμένα. */
  range: { from: string; to: string };
  totals: ShadowReportTotals;
  byDecisionPath: ShadowReportByDecisionPath;
  confidenceDistribution: ConfidenceBucket[];
  lowestConfidence: LowestConfidenceEntry[];
}

// ── GET /admin/messages (T42) ──────────────────────────────────

/**
 * Το query της λίστας, **όπως το γράφει το UI στο URL** — όλες οι τιμές
 * ταξιδεύουν ως strings στο query string· εδώ δηλώνονται με τον σημασιολογικό
 * τους τύπο, ώστε το UI να μη στείλει ποτέ άγνωστο enum. Το api τις
 * ξαναδιαβάζει με zod: πηγή αλήθειας παραμένει εκείνο.
 */
export interface MessageListQuery {
  readonly status?: ProcessedMessageStatus;
  readonly decisionPath?: DecisionPath;
  /** Ο λόγος της απόφασης (D37) — closed enum, όπως τα άλλα δύο. */
  readonly reason?: DecisionReason;
  /** Substring σε `subject` **ή** `fromAddress`, case-insensitive. */
  readonly q?: string;
  /** ISO — κάτω/άνω όριο του `receivedTime` (συμπεριληπτικά). */
  readonly from?: string;
  readonly to?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

/** Πόσα το πολύ ανά σελίδα — μεγαλύτερο `pageSize` απορρίπτεται με `422`. */
export const MESSAGE_LIST_MAX_PAGE_SIZE = 100;
export const MESSAGE_LIST_DEFAULT_PAGE_SIZE = 25;

/**
 * Η **ελαφριά** όψη της απόφασης: μόνο όσα δείχνει η λίστα ως στήλες. Το
 * πλήρες `decision` (reasoning, summary, redacted input) μένει στη
 * λεπτομέρεια — μια σελίδα 100 μηνυμάτων δεν έχει λόγο να κουβαλά 100
 * αιτιολογήσεις του μοντέλου.
 *
 * Τα πεδία είναι προαιρετικά γιατί μήνυμα που δεν πέρασε από LLM (rule skip,
 * thread match) δεν έχει καθόλου `decision`, και το τμήμα υπάρχει μόνο όταν
 * έχει ρυθμιστεί αντιστοίχιση τμημάτων (T37).
 */
export interface MessageDecisionSummary {
  readonly category?: ClassificationCategory;
  readonly department?: string;
  readonly confidence?: number;
}

/**
 * Ο λόγος της απόφασης όπως αποθηκεύεται (D37) — η ένωση των δύο closed enum
 * που ήδη ζουν στο `message.ts`. `null` σημαίνει είτε «δεν υπάρχει λόγος»
 * (ticket / append) είτε «μήνυμα από πριν το D37».
 */
export type DecisionReason = SkipReason | NeedsReviewReason;

/** Μια γραμμή της λίστας — **χωρίς** σώμα email (D23: δεν υπάρχει καν). */
export interface ProcessedMessageListItem {
  readonly zohoMessageId: string;
  readonly zohoThreadId: string | null;
  readonly folderId: string;
  readonly fromAddress: string;
  readonly subject: string;
  /** ISO. */
  readonly receivedTime: string;
  readonly status: ProcessedMessageStatus;
  readonly decisionPath: PersistedDecisionPath;
  readonly deskTicketId: string | null;
  readonly attempts: number;
  readonly shadowMode: boolean;
  /**
   * Ήταν ανοιχτές οι εγγραφές προς το Desk όταν έτρεξε το μήνυμα (D29);
   *
   * **Δεν είναι δεύτερο `shadowMode`**: εκεί δεν έγινε τίποτα προς τα έξω, ενώ
   * εδώ το Zoho Mail τακτοποιήθηκε κανονικά και μόνο το ticket λείπει. Χωρίς
   * αυτό, ένα `TICKETED` με `deskTicketId: null` διαβάζεται ως αποτυχία του
   * Desk. Ποτέ `null`: τα ιστορικά documents χωρίς πεδίο απαντούν `true`.
   */
  readonly deskWritesEnabled: boolean;
  /** Ο κανόνας τακτοποίησης που εφαρμόστηκε σε SKIPPED (D28) — αλλιώς `null`. */
  readonly skippedRuleKey: string | null;
  /** Ο κωδικός του λόγου (D37) — closed enum, πάνω του πατά το φίλτρο. */
  readonly decisionReason: DecisionReason | null;
  /** Κωδικός διάγνωσης· ποτέ περιεχόμενο email (D37). */
  readonly decisionDetail: string | null;
  /** `null` όταν δεν υπάρχει απόφαση ακόμη. */
  readonly decision: MessageDecisionSummary | null;
  /** ISO. */
  readonly createdAt: string | null;
  /** ISO. */
  readonly updatedAt: string | null;
}

export interface MessageListView {
  readonly items: readonly ProcessedMessageListItem[];
  /** Πόσα ταιριάζουν στα φίλτρα συνολικά — όχι πόσα γύρισε η σελίδα. */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

// ── GET /admin/messages/:zohoMessageId ─────────────────────────

/** Μια εγγραφή `classification_audit` στο wire — append-only ιστορικό. */
export interface ClassificationAuditView {
  readonly zohoMessageId: string;
  readonly redactedInput: string;
  /**
   * Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο — αποστολέας,
   * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
   * ποτέ κλήση.
   *
   * Το system μέρος **δεν** αποθηκεύεται: χτίζεται αποκλειστικά από ρυθμίσεις
   * (καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί) και ταυτοποιείται από τα
   * `promptVersion` + `settingsVersion` της ίδιας εγγραφής.
   *
   * Ποτέ `undefined` στο wire: οι εγγραφές πριν το T72 δεν έχουν το πεδίο και
   * διαβάζονται ως `''` — καμία migration.
   */
  readonly sentPrompt: string;
  readonly rawResponse: string;
  readonly parsedResult: Record<string, unknown> | null;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly promptVersion: string;
  readonly settingsVersion: number;
  /** ISO. */
  readonly createdAt: string | null;
}

/**
 * Η λεπτομέρεια: ό,τι έχει η λίστα, **συν** το πλήρες `decision`, το
 * `lastError` και όλες τις εγγραφές audit (νεότερη πρώτη). Απαντά στο «γιατί
 * αυτό το email κατέληξε εκεί;» χωρίς δεύτερη κλήση.
 */
export interface ProcessedMessageDetail
  extends Omit<ProcessedMessageListItem, 'decision'> {
  readonly decision: ClassificationResult | null;
  readonly lastError: string | null;
  readonly audits: readonly ClassificationAuditView[];
  /**
   * Το **ίχνος ενεργειών χειριστή** (D33), παλαιότερη γραμμή πρώτη
   * (append-only). Κενός πίνακας — ποτέ `undefined` — όταν δεν έγινε καμία
   * ενέργεια· τα documents πριν το D33 δεν έχουν καθόλου το πεδίο και
   * διαβάζονται έτσι σωστά, χωρίς migration.
   *
   * **Μόνο στη λεπτομέρεια**: η λίστα δεν το κουβαλά, με το ίδιο σκεπτικό που
   * δεν κουβαλά ούτε audits — μια σελίδα 100 μηνυμάτων δεν έχει λόγο να φέρνει
   * 100 ιστορικά.
   */
  readonly operatorActions: readonly OperatorAction[];
}

// ── GET /admin/stats ───────────────────────────────────────────

/** Πόσο πίσω μπορεί να κοιτάξει το `hours` — 30 μέρες. */
export const STATS_MAX_HOURS = 720;
export const STATS_DEFAULT_HOURS = 24;

/**
 * Aggregates του παραθύρου, με **όλα** τα κλειδιά παρόντα (μηδενικά όπου δεν
 * υπάρχουν εγγραφές): το UI χτίζει σταθερές κάρτες, χωρίς να μαντεύει ποια
 * κλειδιά ήρθαν αυτή τη φορά.
 *
 * Το `byDecisionPath` μετρά μόνο τα τέσσερα γνωστά μονοπάτια — μήνυμα χωρίς
 * απόφαση (`decisionPath: null`) μετρά στο `total` αλλά σε κανένα μονοπάτι,
 * οπότε τα μερικά αθροίσματα **δεν** υποχρεούνται να ισούνται με το `total`.
 */
export interface StatsView {
  readonly total: number;
  readonly byStatus: Readonly<Record<ProcessedMessageStatus, number>>;
  readonly byDecisionPath: Readonly<Record<DecisionPath, number>>;
  /** Πόσα από τα `total` έτρεξαν με `shadowMode: true`. */
  readonly shadow: number;
}

// ── POST /admin/messages/:zohoMessageId/actions/* (D33) ────────

/**
 * Ό,τι επιστρέφει μια **επιτυχημένη** ενέργεια χειριστή — ίδιο σχήμα και για
 * τις τρεις, ώστε το UI να έχει μία ανάγνωση.
 *
 * Επιστρέφεται το **νέο** status μαζί με ολόκληρο το ίχνος: μετά από ενέργεια
 * το UI χρειάζεται και τα δύο, και μια δεύτερη κλήση στη λεπτομέρεια θα
 * μπορούσε να διαβάσει ενδιάμεση κατάσταση (π.χ. ένα rerun που πρόλαβε να
 * τελειώσει).
 */
export interface OperatorActionResponse {
  readonly zohoMessageId: string;
  readonly status: ProcessedMessageStatus;
  readonly decisionPath: PersistedDecisionPath;
  /** Η γραμμή που μόλις γράφτηκε — η τελευταία του `operatorActions`. */
  readonly action: OperatorAction;
  /** Ολόκληρο το ίχνος, νεότερη γραμμή τελευταία (append-only). */
  readonly operatorActions: readonly OperatorAction[];
}

/**
 * Το σώμα του `POST .../actions/approve` (D33) — **όλα προαιρετικά**: ό,τι
 * λείπει έρχεται από την τελευταία κρίση του μοντέλου στο
 * `classification_audit`, και ό,τι δίνεται υπερισχύει.
 *
 * Τα `departmentKey`/`priorityKey` είναι **keys των ρυθμίσεων** (τα σταθερά
 * slugs που βλέπει και το LLM), ποτέ Zoho ids ή τιμές του picklist: η
 * μετάφραση γίνεται στο api με τους ίδιους resolvers του act stage (D20/D31).
 */
export interface ApproveActionRequest {
  readonly category?: ClassificationCategory;
  readonly departmentKey?: string;
  readonly priorityKey?: string;
  /** Το θέμα του ticket· ό,τι λείπει έρχεται από το `suggestedSubject`. */
  readonly subjectOverride?: string;
}

/**
 * Ποιο πεδίο του approve λείπει και πρέπει να το ζητήσει το UI από τον
 * χειριστή — τα ονόματα είναι ακριβώς αυτά του {@link ApproveActionRequest},
 * ώστε το UI να δείχνει το σφάλμα στο σωστό control χωρίς μετάφραση.
 */
export type OperatorActionField = 'category' | 'departmentKey' | 'priorityKey';

/**
 * Γιατί δεν επιτρέπεται η ενέργεια: κωδικός, όχι κείμενο, γιατί πάνω του
 * αποφασίζει το UI τι να προτείνει.
 *
 * Οι δύο πρώτοι αφορούν το **σκαλί λειτουργίας** (D29) και ο guard τους ζει
 * στο API, όχι στο UI (D33): το UI δείχνει τα κουμπιά ανενεργά **με εξήγηση**,
 * αλλά το σύνορο είναι εδώ. Οι υπόλοιποι αφορούν το **αίτημα** του approve και
 * λένε τι πρέπει να διορθωθεί επί τόπου:
 *
 * - `CLASSIFICATION_REQUIRED` — δεν υπάρχει κρίση του μοντέλου (π.χ.
 *   `CONTENT_BLOCKED_SENSITIVE`, breaker ανοιχτός) και το σώμα δεν συμπλήρωσε
 *   τα υποχρεωτικά· ποια είναι, το λέει το `missing`.
 * - `UNKNOWN_DEPARTMENT` / `UNKNOWN_PRIORITY` — το `key` δεν υπάρχει στη
 *   λίστα ρυθμίσεων. Απορρίπτεται **τώρα** και όχι με νέο `NEEDS_REVIEW`: ο
 *   χειριστής είναι μπροστά και το λάθος διορθώνεται επί τόπου (D20/D31 — ποτέ
 *   σιωπηλό fallback σε προεπιλεγμένο τμήμα ή προτεραιότητα).
 */
export type OperatorActionBlockedReason =
  | 'SHADOW_MODE'
  | 'DESK_WRITES_DISABLED'
  | 'CLASSIFICATION_REQUIRED'
  | 'UNKNOWN_DEPARTMENT'
  | 'UNKNOWN_PRIORITY';

/** `422` — η ενέργεια δεν επιτρέπεται ή το αίτημα δεν είναι πλήρες. */
export interface OperatorActionBlockedBody {
  readonly statusCode: 422;
  readonly message: string;
  readonly reason: OperatorActionBlockedReason;
  /** Μόνο σε `CLASSIFICATION_REQUIRED`: τι να ζητήσει το UI. */
  readonly missing?: readonly OperatorActionField[];
}

/**
 * Ποιο **εξωτερικό** σύστημα δεν απάντησε. Η διάκριση δεν είναι διακοσμητική:
 * σε `MAIL_UNAVAILABLE` δεν υπάρχει ticket και το μήνυμα γύρισε σε
 * `NEEDS_REVIEW`, ενώ το `DESK_UNAVAILABLE` λέει στον χειριστή ότι φταίει το
 * Desk και όχι το ίδιο το email.
 */
export type OperatorActionUpstreamReason =
  | 'MAIL_UNAVAILABLE'
  | 'DESK_UNAVAILABLE';

/**
 * `502` — η ενέργεια σταμάτησε σε εξωτερικό σύστημα **πριν** δημιουργηθεί
 * ticket, και η μετάβαση status αναιρέθηκε: το μήνυμα είναι ξανά
 * `NEEDS_REVIEW` και η αποτυχία μένει γραμμένη στο ίχνος (D33). Ορατή
 * αποτυχία, ποτέ μισοτελειωμένη κατάσταση.
 */
export interface OperatorActionUpstreamErrorBody {
  readonly statusCode: 502;
  readonly message: string;
  readonly reason: OperatorActionUpstreamReason;
}

/**
 * `409` — το status δεν είναι (πια) `NEEDS_REVIEW`.
 *
 * Δεύτερο κλικ, δεύτερη καρτέλα, retry: η μετάβαση είναι το κλείδωμα (D33) και
 * η δεύτερη προσπάθεια δεν εκτελεί τίποτα. Το `currentStatus` λέει στο UI τι
 * βρήκε, ώστε το μήνυμα να είναι «η κατάσταση άλλαξε στο μεταξύ» και όχι
 * σφάλμα σαν να φταίει ο χρήστης.
 */
export interface OperatorActionConflictBody {
  readonly statusCode: 409;
  readonly message: string;
  readonly currentStatus: ProcessedMessageStatus;
  readonly requiredStatus: ProcessedMessageStatus;
}

// ── Σφάλματα query των read endpoints ──────────────────────────

/** Ένα άκυρο query param — το UI το δείχνει δίπλα στο αντίστοιχο φίλτρο. */
export interface QueryParamError {
  readonly param: string;
  readonly message: string;
}

/**
 * `422` — το query πέρασε συντακτικά αλλά ζητά κάτι που δεν υπάρχει (άγνωστο
 * enum, `pageSize` πάνω από το όριο, ανάποδο εύρος ημερομηνιών). Ρητή
 * απόρριψη, ποτέ σιωπηλή αγνόηση του φίλτρου: μια λίστα «όλων» που ο χρήστης
 * νόμιζε ότι είναι φιλτραρισμένη είναι χειρότερη από ένα σφάλμα.
 */
export interface AdminQueryErrorBody {
  readonly statusCode: 422;
  readonly message: string;
  readonly errors: readonly QueryParamError[];
}
