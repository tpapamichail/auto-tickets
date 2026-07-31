/**
 * Το μήνυμα και η απόφασή του, **όπως ταξιδεύουν στο wire**.
 *
 * Ό,τι υπάρχει εδώ αντιγράφει πιστά το συμβόλαιο του api· δεν το βελτιώνει.
 * Πηγή αλήθειας παραμένουν τα zod schemas και τα Mongoose schemas του
 * `apps/api` — εδώ ζουν μόνο οι TypeScript τύποι, ώστε το UI να σπάει σε
 * compile time όταν το συμβόλαιο αλλάξει.
 */

/**
 * Οι καταστάσεις ενός `processed_messages` εγγράφου — ακριβώς το enum του
 * `processed-message.schema.ts`.
 *
 * `CLAIMED` και `CLASSIFIED` είναι **ενδιάμεσες**: μήνυμα σε επεξεργασία ή
 * εγκαταλελειμμένο claim, όχι τελική απόφαση.
 */
export const PROCESSED_MESSAGE_STATUSES = [
  'CLAIMED',
  'CLASSIFIED',
  'TICKETED',
  'APPENDED',
  'SKIPPED',
  'NEEDS_REVIEW',
  'FAILED',
] as const;

export type ProcessedMessageStatus =
  (typeof PROCESSED_MESSAGE_STATUSES)[number];

/**
 * Ποιος έκρινε: ο κανόνας, το μοντέλο, το thread matching ή το fallback
 * μονοπάτι όταν όλα τα άλλα απέτυχαν.
 */
export const DECISION_PATHS = [
  'RULE',
  'LLM',
  'THREAD_MATCH',
  'FALLBACK',
] as const;

export type DecisionPath = (typeof DECISION_PATHS)[number];

/**
 * Το `decisionPath` όπως αποθηκεύεται και όπως φεύγει προς τα έξω: το `null`
 * σημαίνει «δεν έχει ληφθεί ακόμη απόφαση» (στην pipeline η ίδια κατάσταση
 * εκφράζεται με **απουσία** του πεδίου).
 */
export type PersistedDecisionPath = DecisionPath | null;

/**
 * Δικό μας taxonomy (D4) — **δεν** αντιστοιχεί στο `category` picklist του
 * Desk. Η τιμή γράφεται στο `classification_audit` και περνά στο ticket ως tag.
 */
export const CLASSIFICATION_CATEGORIES = [
  'hosting',
  'domains',
  'email',
  'ssl',
  'website',
  'billing',
  'technical',
  'other',
] as const;

export type ClassificationCategory = (typeof CLASSIFICATION_CATEGORIES)[number];

/**
 * D13 — το picklist του Zoho Desk δέχεται **μόνο** αυτές τις τρεις τιμές.
 *
 * Παραμένουν η **προεπιλογή** (D31): όταν η ρύθμιση `zohoDeskPriorities` είναι
 * κενή, αυτό ακριβώς είναι το enum που βλέπει το μοντέλο και αυτό που φτάνει
 * αυτούσιο στο Desk. Έπαψαν μόνο να είναι ο **τύπος** του πεδίου `priority`.
 */
export const CLASSIFICATION_PRIORITIES = ['Normal', 'Medium', 'High'] as const;

export type ClassificationPriority = (typeof CLASSIFICATION_PRIORITIES)[number];

/**
 * Το αποτέλεσμα του LLM όπως ταξιδεύει ως JSON (π.χ. στο `decision` ενός
 * `processed_messages`).
 *
 * Τα πεδία τμήματος είναι **προαιρετικά**: υπάρχουν μόνο όταν ο διαχειριστής
 * έχει ορίσει `zohoDeskDepartments` (T37/T38). Στο api ο ίδιος τύπος
 * παράγεται από το zod schema του `classification.schema.ts` — εκεί μένει και
 * το runtime validation.
 */
export interface ClassificationResult {
  isSupportRequest: boolean;
  confidence: number;
  reasoning: string;
  category: ClassificationCategory;
  /**
   * **`string`, όχι `ClassificationPriority`** (D31, «ο τύπος οφείλει να λέει
   * την αλήθεια»). Με κενή `zohoDeskPriorities` η τιμή είναι μία από τις τρεις
   * του D13· με ορισμένη λίστα είναι ένα `key` της ρύθμισης, που το `act`
   * stage μεταφράζει σε `zohoPriority`. Ένας στενότερος τύπος εδώ θα ήταν
   * ψέμα, και ένα cast που τον κρύβει χειρότερο από τον πλατύ τύπο: ο compiler
   * θα σταματούσε να ελέγχει **και** θα ισχυριζόταν ότι ελέγχει. Ίδια επιλογή
   * με το `department` του D20, ένα πεδίο πιο κάτω.
   */
  priority: string;
  suggestedSubject: string;
  summary: string;
  containsCredentials: boolean;
  department?: string;
  departmentConfidence?: number;
}

/**
 * Λόγοι απόρριψης — **closed enum**, όχι ελεύθερο κείμενο: πάνω τους μετράμε
 * και φιλτράρουμε.
 */
export const SKIP_REASONS = [
  'AUTO_SUBMITTED',
  'DROP_SENDER',
  'BLOCKED_DOMAIN',
  'NOT_SUPPORT_REQUEST',
] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

/**
 * Λόγοι που κάτι πάει σε ανθρώπινη κρίση — επίσης **closed enum**. Καλύπτουν
 * κάθε σημείο όπου ισχύει «σε αμφιβολία → NEEDS_REVIEW, ποτέ σιωπηλή
 * απόρριψη».
 */
export const NEEDS_REVIEW_REASONS = [
  'LOW_CONFIDENCE',
  'LOW_DEPARTMENT_CONFIDENCE',
  'LLM_UNAVAILABLE',
  'LLM_INVALID_OUTPUT',
  'LLM_ERROR',
  'CONTENT_UNAVAILABLE',
  'CONTENT_EMPTY',
  'CONTAINS_CREDENTIALS',
  'CONTENT_BLOCKED_SENSITIVE',
] as const;

export type NeedsReviewReason = (typeof NEEDS_REVIEW_REASONS)[number];

/** Οι τιμές του `Decision.kind` ως runtime λίστα (μετρικές, αναφορές). */
export const DECISION_KINDS = [
  'CREATE_TICKET',
  'APPEND_TO_TICKET',
  'NEEDS_REVIEW',
  'SKIP',
] as const;

export type DecisionKind = (typeof DECISION_KINDS)[number];
