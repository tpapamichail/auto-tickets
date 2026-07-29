/**
 * Τα σχήματα των admin responses — ό,τι ταξιδεύει σήμερα ανάμεσα στο
 * `/admin/*` του api και στο UI.
 *
 * Κανόνας: **wire μορφή**. Ημερομηνίες ως ISO strings, καμία κλάση, κανένα
 * `Date`, τίποτα που να μην επιβιώνει από `JSON.stringify`.
 */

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
  | 'DEPARTMENT_NOT_IN_ORG';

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

export interface LlmModelOption {
  readonly id: string;
  readonly name: string;
  /** Ο έλεγχος του D10, **ορατός πριν** την επιλογή αντί για crash μετά. */
  readonly supportsStructuredOutputs: boolean;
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
