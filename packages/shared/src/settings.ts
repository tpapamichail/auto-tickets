/**
 * Οι ρυθμίσεις, **όπως τις βλέπει το UI**.
 *
 * Πηγή αλήθειας παραμένει το zod `SETTINGS_DEFINITION` του
 * `apps/api/src/config/settings.schema.ts`: εδώ δεν ξαναγράφεται κανένα zod,
 * μόνο οι TypeScript τύποι. Το api ελέγχει τη συμφωνία των δύο με
 * `satisfies`/type assertion, ώστε απόκλιση να σπάει compile και όχι runtime.
 */

/**
 * Από ποιο σκαλί της αλυσίδας του D17 ήρθε η τιμή. `'default'` σημαίνει «ούτε
 * από τη βάση ούτε από το env» — για τις υποχρεωτικές ρυθμίσεις συνυπάρχει με
 * **απούσα** τιμή.
 */
export type SettingSource = 'db' | 'env' | 'default';

/** Οι ομάδες της φόρμας, με τη σειρά που εμφανίζονται στο UI. */
export type SettingGroup =
  | 'zohoMail'
  | 'zohoDesk'
  | 'openRouter'
  | 'classification'
  | 'ingestion'
  | 'pipeline'
  | 'rules'
  | 'admin';

/** Μία ομάδα του `GET /admin/settings/schema`. */
export interface SettingGroupDefinition {
  key: SettingGroup;
  label: string;
}

/** Αριθμητικό control — τα όρια ταξιδεύουν στο UI μαζί με τον τύπο. */
export interface NumberControl {
  type: 'number';
  min?: number;
  max?: number;
  step?: number;
}

/** Κλειστό σύνολο τιμών — οι επιλογές ταξιδεύουν στο UI με τον τύπο. */
export interface ChoiceControl {
  type: 'choice';
  options: readonly { readonly value: string; readonly label: string }[];
}

/** Ό,τι δεν χρειάζεται παραμέτρους: το είδος του widget αρκεί. */
export interface SimpleControl {
  type:
    | 'text'
    | 'boolean'
    | 'string-list'
    | 'department-mapping-list'
    | 'skipped-rule-list'
    | 'priority-mapping-list'
    | 'account-select'
    | 'folder-select'
    | 'label-select'
    | 'department-select'
    | 'org-select'
    | 'model-select';
}

export type SettingControl = NumberControl | ChoiceControl | SimpleControl;

export type SettingControlType = SettingControl['type'];

/**
 * Τι γίνεται με ένα μήνυμα όταν κριθεί η έκβασή του (D24).
 *
 * - `move` — μετακίνηση σε φάκελο· η συμπεριφορά του D16, προεπιλογή.
 * - `label` — ετικέτα, το μήνυμα μένει στη θέση του.
 * - `both` — και τα δύο.
 *
 * Οι **τιμές** ζουν στο `DISPOSITIONS` του `settings.schema.ts` (πηγή
 * αλήθειας), που κατοχυρώνει σε compile time ότι δεν αποκλίνουν από εδώ.
 */
export type Disposition = 'move' | 'label' | 'both';

/**
 * Τα κλειδιά κάθε λειτουργικής ρύθμισης — camelCase, ίδια στη βάση και στο
 * API. Είναι **αντίγραφο** των κλειδιών του `SETTINGS_DEFINITION`: το api
 * κατοχυρώνει την ταυτότητα των δύο λιστών σε compile time.
 */
export type SettingKey =
  // ── Zoho Mail ────────────────────────────────────────────────
  | 'zohoMailAccountId'
  | 'zohoMailInboxFolderId'
  // Ανά έκβαση: τι γίνεται (disposition), σε ποιον φάκελο, με ποια ετικέτα (D24).
  | 'zohoMailReviewDisposition'
  | 'zohoMailReviewFolderId'
  | 'zohoMailReviewLabelId'
  | 'zohoMailTicketedDisposition'
  | 'zohoMailTicketedFolderId'
  | 'zohoMailTicketedLabelId'
  | 'zohoMailSkippedDisposition'
  | 'zohoMailSkippedFolderId'
  | 'zohoMailSkippedLabelId'
  // Κανόνες τακτοποίησης SKIPPED, σημασιολογικό ταίριασμα από το LLM (D28).
  | 'zohoMailSkippedRules'
  | 'zohoVerifyFoldersOnBoot'
  // ── Zoho Desk ────────────────────────────────────────────────
  | 'zohoDeskOrgId'
  | 'zohoDeskDefaultDepartmentId'
  | 'zohoDeskDepartments'
  // Αντιστοίχιση προτεραιοτήτων στο picklist `priority` του Desk (D31).
  | 'zohoDeskPriorities'
  // ── OpenRouter ───────────────────────────────────────────────
  | 'openRouterModel'
  | 'openRouterTemperature'
  | 'openRouterAppUrl'
  | 'openRouterAppTitle'
  | 'openRouterVerifyModelOnBoot'
  | 'openRouterEnablePromptCache'
  // ── Ταξινόμηση ───────────────────────────────────────────────
  | 'llmSupportConfidenceThreshold'
  | 'llmNotSupportConfidenceThreshold'
  | 'llmDepartmentConfidenceThreshold'
  | 'llmSkippedRuleConfidenceThreshold'
  | 'llmCircuitBreakerFailures'
  | 'llmCircuitBreakerCooldownMs'
  // ── Συλλογή μηνυμάτων ────────────────────────────────────────
  | 'pollerEnabled'
  | 'pollIntervalSeconds'
  | 'pollPageSize'
  | 'pollMaxPages'
  | 'pollOverlapMinutes'
  | 'claimReaperStaleMinutes'
  | 'claimReaperMaxAttempts'
  // ── Επεξεργασία ──────────────────────────────────────────────
  | 'shadowMode'
  | 'deskWritesEnabled'
  | 'maxContentChars'
  // ── Κανόνες ──────────────────────────────────────────────────
  | 'blockedDomains'
  | 'dropSenders'
  // ── Διαχείριση ───────────────────────────────────────────────
  | 'metricsRequireAuth';

/** Ένα πεδίο της φόρμας, όπως το εκθέτει το `GET /admin/settings/schema`. */
export interface SettingsFormField {
  key: SettingKey;
  label: string;
  help?: string;
  group: SettingGroup;
  /**
   * Ανθρώπινη ετικέτα υποενότητας **μέσα** στην ομάδα — ελληνικά, όπως το
   * `label`. Είναι προαιρετική επειδή η υποδιαίρεση είναι εξαίρεση, όχι
   * κανόνας: ομάδα όπου κανένα πεδίο δεν έχει `section` ζωγραφίζεται ακριβώς
   * όπως πριν, μία συνεχής λίστα χωρίς επικεφαλίδες. Την χρειάζονται μόνο οι
   * ομάδες όπου επαναλαμβάνονται όμοια πεδία ανά περίπτωση (οι τρεις εκβάσεις
   * του D24), και εκεί η ομαδοποίηση λέει σε **ποια** περίπτωση ανήκει το
   * καθένα. Πεδία με ίδια τιμή, διαδοχικά στη σειρά του schema, ανήκουν στην
   * ίδια υποενότητα.
   */
  section?: string;
  control: SettingControl;
  /** Το όνομα της env μεταβλητής, για το fallback του D17. */
  env: string;
  required: boolean;
  /** `true` όταν η αλλαγή δεν πιάνει χωρίς restart. */
  restartRequired: boolean;
  default?: unknown;
}

/**
 * Ό,τι επιστρέφει το `GET /admin/settings/schema`: μόνο σειριοποιήσιμα
 * δεδομένα — κανένα zod object δεν διαρρέει προς το UI.
 */
export interface SettingsFormSchema {
  groups: SettingGroupDefinition[];
  fields: SettingsFormField[];
}

/**
 * Ένα τμήμα της εταιρείας, αντιστοιχισμένο σε department του Zoho Desk (T37).
 *
 * Το `key` είναι σταθερό slug και όχι το Zoho ID: το ID αλλάζει ανά οργανισμό,
 * το slug γράφεται στο audit και μένει διαβάσιμο. Αυτό βλέπει και το LLM.
 */
export interface DepartmentMapping {
  /** Σταθερό slug — αυτό βλέπει το LLM, ποτέ το Zoho ID. */
  readonly key: string;
  /** Ανθρώπινο όνομα για το UI. */
  readonly label: string;
  /** Πότε επιλέγεται αυτό το τμήμα — πάει αυτούσιο στο prompt. */
  readonly description: string;
  /** Το ID του department στο Zoho Desk. */
  readonly zohoDepartmentId: string;
}

/**
 * Ένα σκαλί προτεραιότητας, αντιστοιχισμένο στην τιμή του picklist `priority`
 * του Zoho Desk (D31, αναθεώρηση του D13).
 *
 * Το `priority` δεν είναι σταθερά του Desk — είναι picklist που κάθε
 * οργανισμός παραμετροποιεί, και η μετάβαση demo → production (D14) είναι
 * ακριβώς η στιγμή που αλλάζει το org. Ίδιο μοτίβο με το `DepartmentMapping`:
 * το `key` είναι σταθερό slug — αυτό βλέπει το LLM, ποτέ την τιμή του Desk.
 */
export interface PriorityMapping {
  /** Σταθερό slug — αυτό βλέπει το LLM, ποτέ την τιμή του Desk. */
  readonly key: string;
  /** Ανθρώπινο όνομα για το UI. */
  readonly label: string;
  /** Πότε επιλέγεται αυτή η προτεραιότητα — πάει αυτούσια στο prompt. */
  readonly description: string;
  /** Η τιμή του picklist `priority` στο Zoho Desk, αυτούσια. */
  readonly zohoPriority: string;
}

/**
 * Κανόνας τακτοποίησης SKIPPED μηνυμάτων (D28): το LLM επιλέγει ποιος κανόνας
 * ταιριάζει και το μήνυμα παίρνει την έκβαση του κανόνα αντί για την
 * προεπιλεγμένη έκβαση των SKIPPED (D24).
 *
 * Το `key` είναι σταθερό slug — αυτό βλέπει το LLM, ποτέ Zoho ID (ίδιο μοτίβο
 * με το `DepartmentMapping`). Η τιμή `'none'` είναι δεσμευμένη: σημαίνει
 * «κανένας κανόνας δεν ταιριάζει» στο enum που βλέπει το μοντέλο.
 */
export interface SkippedRule {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly disposition: Disposition;
  readonly folderId?: string;
  readonly labelId?: string;
  readonly markAsRead: boolean;
}

/**
 * Μία μεταβολή πεδίου στο ιστορικό ρυθμίσεων. Το `from` είναι η **επιλυμένη**
 * προηγούμενη τιμή (db → env → default, D17) και το `fromSource` λέει από πού
 * ήρθε — το UI δείχνει «50 (από .env) → 25» αντί για «→ 25».
 */
export interface SettingsChangeEntry {
  key: string;
  from: unknown;
  to: unknown;
  fromSource: SettingSource;
}

/**
 * Μία εγγραφή του `GET /admin/settings/history`.
 *
 * Το `changedAt` είναι **ISO string**: στο api το πεδίο είναι `Date`, αλλά ό,τι
 * φτάνει στο UI έχει ήδη περάσει από `JSON.stringify`.
 */
export interface SettingsHistoryEntry {
  readonly version: number;
  readonly changes: readonly SettingsChangeEntry[];
  readonly changedAt: string;
  readonly changedBy: string;
}
