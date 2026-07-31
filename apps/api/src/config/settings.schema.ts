import { z } from 'zod';

import type {
  ChoiceControl,
  DepartmentMapping,
  Disposition,
  NumberControl,
  PriorityMapping,
  SettingControl,
  SettingGroup,
  SettingGroupDefinition,
  SettingKey,
  SettingsFormField,
  SettingsFormSchema,
  SimpleControl,
  SkippedRule,
} from '@auto-tickets/shared';

/**
 * Οι **τύποι** του συμβολαίου ζουν στο `@auto-tickets/shared` (T41): τους
 * διαβάζει και το UI, οπότε μια αλλαγή τους πρέπει να σπάει compile και στις
 * δύο πλευρές. Εδώ μένει η πηγή αλήθειας των **τιμών** — το zod, τα defaults,
 * τα metadata — και οι assertions πιο κάτω κατοχυρώνουν ότι τα δύο συμφωνούν.
 */
export type {
  ChoiceControl,
  DepartmentMapping,
  Disposition,
  NumberControl,
  PriorityMapping,
  SettingControl,
  SettingGroup,
  SettingGroupDefinition,
  SettingKey,
  SettingsFormField,
  SettingsFormSchema,
  SimpleControl,
  SkippedRule,
};

/**
 * `true` μόνο όταν τα δύο union types είναι **ταυτόσημα** (και προς τις δύο
 * κατευθύνσεις). Χρησιμοποιείται για να σπάει το build όταν το shared και το
 * `SETTINGS_DEFINITION` αποκλίνουν.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Η **μοναδική** πηγή αλήθειας για τις λειτουργικές ρυθμίσεις (D17).
 *
 * Κάθε ρύθμιση δηλώνεται μία φορά στο `SETTINGS_DEFINITION`, μαζί με το zod
 * schema της, το όνομα της αντίστοιχης env μεταβλητής και τα metadata που
 * χρειάζεται το UI για να χτίσει τη φόρμα. Όλα τα υπόλοιπα —το zod object του
 * API, οι default τιμές, το mapping env → ρύθμιση, το schema της φόρμας—
 * **παράγονται** από εδώ· δύο ξεχωριστοί ορισμοί θα απέκλιναν.
 *
 * Τα κλειδιά της βάσης και του API είναι camelCase. Η μόνη θέση όπου
 * συνυπάρχουν οι δύο γραφές είναι το πεδίο `env` κάθε ορισμού.
 *
 * Τι ΔΕΝ ζει εδώ: οι bootstrap μεταβλητές (`env.schema.ts`) — υποδομή,
 * secrets, region, transport, `QUEUE_CONCURRENCY`.
 */

// ── Metadata: τύποι ────────────────────────────────────────────
/** Οι ομάδες της φόρμας, με τη σειρά που εμφανίζονται στο UI. */
export const SETTING_GROUPS = [
  { key: 'zohoMail', label: 'Zoho Mail' },
  { key: 'zohoDesk', label: 'Zoho Desk' },
  { key: 'openRouter', label: 'OpenRouter' },
  { key: 'classification', label: 'Ταξινόμηση' },
  { key: 'ingestion', label: 'Συλλογή μηνυμάτων' },
  { key: 'pipeline', label: 'Επεξεργασία' },
  { key: 'rules', label: 'Κανόνες' },
  { key: 'admin', label: 'Διαχείριση' },
] as const satisfies readonly SettingGroupDefinition[];

/** Απόκλιση των ομάδων από το shared σπάει εδώ, όχι στο runtime του UI. */
const _settingGroupsAgree: Exact<
  (typeof SETTING_GROUPS)[number]['key'],
  SettingGroup
> = true;
void _settingGroupsAgree;

export interface SettingDefinition {
  /** Το zod της **τιμής** (όχι του string του env) — validation του API. */
  schema: z.ZodType;
  /** Το όνομα της env μεταβλητής, για το fallback του D17. */
  env: string;
  group: SettingGroup;
  control: SettingControl;
  label: string;
  help?: string;
  /**
   * Ετικέτα υποενότητας μέσα στην ομάδα — προαιρετική: ομάδα χωρίς `section`
   * πουθενά ζωγραφίζεται όπως πριν. Ταξιδεύει αυτούσια στο UI.
   */
  section?: string;
  /** `true` μόνο όταν η απουσία της κάνει το σύστημα άχρηστο (D18). */
  required: boolean;
  /** `true` όταν η αλλαγή δεν πιάνει χωρίς restart — το UI το δηλώνει. */
  restartRequired: boolean;
}

// ── Δομικά στοιχεία των schemas ────────────────────────────────
const REQUIRED_MESSAGE = 'είναι υποχρεωτικό πεδίο';

const requiredString = () =>
  z.string(REQUIRED_MESSAGE).min(1, REQUIRED_MESSAGE);

const optionalUrl = () => z.url('πρέπει να είναι έγκυρο URL').optional();

/**
 * Προαιρετικό κείμενο: απόν **ή κενό** σημαίνει «δεν έχει οριστεί». Δεν
 * απορρίπτει το κενό string, γιατί έτσι σβήνει μια τιμή η φόρμα· ό,τι είναι
 * κενό μετράει ως απόν παντού (`missingDispositionTargets`, `folderId()` του
 * act stage), ώστε κενό id να μη φτάνει ποτέ στο Zoho.
 */
const optionalString = () => z.string('πρέπει να είναι κείμενο').optional();

/**
 * Οι τρεις εκβάσεις του D24. Οι **τιμές** ορίζονται εδώ (πηγή αλήθειας) και ο
 * τύπος `Disposition` ζει στο `@auto-tickets/shared`, ώστε να τον βλέπει και το
 * UI· η assertion πιο κάτω σπάει το build αν οι δύο αποκλίνουν.
 */
export const DISPOSITIONS = ['move', 'label', 'both'] as const;

const _dispositionsAgree: Exact<(typeof DISPOSITIONS)[number], Disposition> =
  true;
void _dispositionsAgree;

/** Οι επιλογές όπως τις δείχνει η φόρμα — ταξιδεύουν μαζί με τον τύπο. */
export const DISPOSITION_OPTIONS = [
  { value: 'move', label: 'Μετακίνηση σε φάκελο' },
  { value: 'label', label: 'Ετικέτα, χωρίς μετακίνηση' },
  { value: 'both', label: 'Και τα δύο' },
] as const satisfies ChoiceControl['options'];

const DISPOSITION_MESSAGE =
  'πρέπει να είναι μία από τις τιμές: move, label, both';

/**
 * Οι ετικέτες των τριών υποενοτήτων της ομάδας `zohoMail` — μία ανά έκβαση του
 * D24. Σταθερές και όχι inline strings, ώστε τα τρία ή τέσσερα πεδία κάθε
 * τριάδας να μη μπορούν να αποκλίνουν με ένα τυπογραφικό: το UI ομαδοποιεί με
 * **ισότητα τιμής**, οπότε ένας διαφορετικός τόνος θα έσπαγε την τριάδα στα δύο.
 */
const REVIEW_SECTION = 'Όσα χρειάζονται έλεγχο';
const TICKETED_SECTION = 'Όσα έγιναν ticket';
const SKIPPED_SECTION = 'Όσα παραλείφθηκαν';

/**
 * Default `'move'`: κάθε υπάρχον περιβάλλον συμπεριφέρεται ακριβώς όπως πριν
 * το D24, χωρίς καμία ενέργεια. Το feature είναι opt-in.
 */
const disposition = () =>
  z.enum(DISPOSITIONS, DISPOSITION_MESSAGE).default('move');

const booleanValue = (defaultValue: boolean) =>
  z.boolean('πρέπει να είναι true ή false').default(defaultValue);

const textWithDefault = (defaultValue: string) =>
  z.string(REQUIRED_MESSAGE).min(1, REQUIRED_MESSAGE).default(defaultValue);

/**
 * Οι λίστες φτάνουν από το API ως `string[]`. Το normalization —trim,
 * lowercase, πέταμα των κενών— μένει ίδιο με ό,τι έκανε το comma-separated
 * parsing του `.env`, ώστε ο rule engine να βλέπει ό,τι έβλεπε πάντα.
 */
export function normalizeStringList(values: readonly string[]): string[] {
  return values
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length > 0);
}

const stringList = (defaultValue: readonly string[]) =>
  z
    .array(
      z.string('πρέπει να είναι κείμενο'),
      'πρέπει να είναι λίστα από κείμενα',
    )
    .transform(normalizeStringList)
    .default(normalizeStringList(defaultValue));

/**
 * Το `DepartmentMapping` (τύπος στο `@auto-tickets/shared`) είναι **δεδομένα,
 * όχι κώδικας**: τα τμήματα αλλάζουν χωρίς deploy. Πάνω στη λίστα χτίζεται το
 * enum που βλέπει το μοντέλο (T38) και η δρομολόγηση του ticket (T39).
 */

/** Πεζά και σταθερά: είναι τιμή enum που ταξιδεύει προς το μοντέλο. */
const DEPARTMENT_KEY_PATTERN = /^[a-z][a-z0-9_-]*$/;

const DEPARTMENT_KEY_MESSAGE =
  'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο ' +
  'πεζά, ψηφία, - ή _';

const DEPARTMENT_DESCRIPTION_MESSAGE =
  'η περιγραφή του τμήματος είναι υποχρεωτική';

const departmentMapping = () =>
  z.object(
    {
      key: z
        .string(DEPARTMENT_KEY_MESSAGE)
        .max(32, 'το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες')
        .regex(DEPARTMENT_KEY_PATTERN, DEPARTMENT_KEY_MESSAGE),
      label: z
        .string('το όνομα του τμήματος είναι υποχρεωτικό')
        .min(1, 'το όνομα του τμήματος είναι υποχρεωτικό')
        .max(
          60,
          'το όνομα του τμήματος δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
        ),
      // Υποχρεωτική: χωρίς περιγραφή το LLM δεν έχει βάση να επιλέξει — ένα
      // `key` σαν `dept2` δεν λέει τίποτα σε κανέναν, ούτε στον άνθρωπο.
      description: z
        .string(DEPARTMENT_DESCRIPTION_MESSAGE)
        .min(1, DEPARTMENT_DESCRIPTION_MESSAGE)
        .max(
          200,
          'η περιγραφή του τμήματος δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
        ),
      zohoDepartmentId: z
        .string('το id του τμήματος στο Zoho Desk είναι υποχρεωτικό')
        .min(1, 'το id του τμήματος στο Zoho Desk είναι υποχρεωτικό'),
    },
    'πρέπει να είναι τμήμα με key, όνομα, περιγραφή και Zoho department',
  );

/**
 * Η λίστα των τμημάτων. Δύο κανόνες την ορίζουν:
 *
 * - Τα `key` είναι **μοναδικά**: δύο ίδια θα έκαναν το enum του T38
 *   διφορούμενο, και καμία επιλογή του μοντέλου δεν θα ήταν αναγώγιμη σε ένα
 *   τμήμα.
 * - Δύο `key` που δείχνουν στο **ίδιο** Zoho department **επιτρέπονται**:
 *   σπάνιο, αλλά όχι λάθος (δύο σημασιολογικές κατηγορίες, ένα ticket queue).
 */
const departmentMappingList = () =>
  z
    .array(departmentMapping(), 'πρέπει να είναι λίστα από τμήματα')
    .max(20, 'δεν μπορούν να οριστούν πάνω από 20 τμήματα')
    .refine(
      (departments) =>
        new Set(departments.map((department) => department.key)).size ===
        departments.length,
      'τα key των τμημάτων πρέπει να είναι μοναδικά',
    )
    .default([]);

/**
 * Το `PriorityMapping` (τύπος στο `@auto-tickets/shared`) είναι το ίδιο
 * μοτίβο δεδομένων με το `DepartmentMapping`, αλλά με μία σκόπιμη διαφορά
 * (D31): το `zohoPriority` είναι **ελεύθερο κείμενο**, όχι enum ούτε
 * περιορισμένο σε `Normal | Medium | High` του D13 — δεν ξέρουμε τι picklist
 * έχει το org του πελάτη. Το «ανήκει στο picklist του Desk» είναι ζωντανό
 * validation και ζει στο PUT (T76), όχι εδώ.
 */

const PRIORITY_DESCRIPTION_MESSAGE =
  'η περιγραφή της προτεραιότητας είναι υποχρεωτική';

const priorityMapping = () =>
  z.object(
    {
      key: z
        .string(DEPARTMENT_KEY_MESSAGE)
        .max(32, 'το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες')
        .regex(DEPARTMENT_KEY_PATTERN, DEPARTMENT_KEY_MESSAGE),
      label: z
        .string('το όνομα της προτεραιότητας είναι υποχρεωτικό')
        .min(1, 'το όνομα της προτεραιότητας είναι υποχρεωτικό')
        .max(
          60,
          'το όνομα της προτεραιότητας δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
        ),
      // Υποχρεωτική: χωρίς περιγραφή το LLM δεν έχει βάση να επιλέξει — ίδιος
      // λόγος με την περιγραφή τμήματος (D20).
      description: z
        .string(PRIORITY_DESCRIPTION_MESSAGE)
        .min(1, PRIORITY_DESCRIPTION_MESSAGE)
        .max(
          200,
          'η περιγραφή της προτεραιότητας δεν μπορεί να ξεπερνά τους 200 ' +
            'χαρακτήρες',
        ),
      // Ελεύθερο κείμενο, σκόπιμα: το picklist `priority` του Desk είναι
      // παραμετροποιήσιμο ανά org (D31) — κανένα enum δεν το περιορίζει εδώ.
      zohoPriority: z
        .string('η τιμή της προτεραιότητας στο Zoho Desk είναι υποχρεωτική')
        .min(1, 'η τιμή της προτεραιότητας στο Zoho Desk είναι υποχρεωτική')
        .max(
          60,
          'η τιμή της προτεραιότητας στο Zoho Desk δεν μπορεί να ξεπερνά ' +
            'τους 60 χαρακτήρες',
        ),
    },
    'πρέπει να είναι προτεραιότητα με key, όνομα, περιγραφή και τιμή Zoho Desk',
  );

/**
 * Η λίστα των προτεραιοτήτων. Ίδιοι δύο κανόνες με τα τμήματα (D20):
 *
 * - Τα `key` είναι **μοναδικά** — δύο ίδια θα έκαναν διφορούμενο το enum που
 *   βλέπει το μοντέλο (T77).
 * - Δύο `key` που δείχνουν στην **ίδια** τιμή του Desk **επιτρέπονται**: δύο
 *   σημασιολογικά σκαλιά, ένα picklist value.
 *
 * `.max(10)`: οι προτεραιότητες είναι λιγότερες από τα τμήματα στην πράξη —
 * ένα org που παραμετροποιεί το `priority` σπάνια ξεπερνά μια χούφτα σκαλιά.
 */
const priorityMappingList = () =>
  z
    .array(priorityMapping(), 'πρέπει να είναι λίστα από προτεραιότητες')
    .max(10, 'δεν μπορούν να οριστούν πάνω από 10 προτεραιότητες')
    .refine(
      (priorities) =>
        new Set(priorities.map((priority) => priority.key)).size ===
        priorities.length,
      'τα key των προτεραιοτήτων πρέπει να είναι μοναδικά',
    )
    .default([]);

/**
 * Κανόνες τακτοποίησης SKIPPED (D28) — ίδιο μοτίβο δεδομένων με το
 * `departmentMapping()`, αλλά με ένα επιπλέον σημασιολογικό refine ανά
 * κανόνα: η έκβασή του (`disposition`) καθορίζει ποιο πεδίο-στόχος είναι
 * υποχρεωτικό.
 */

/** Τιμή δεσμευμένη για το enum που βλέπει το μοντέλο: «κανένας κανόνας». */
const RESERVED_SKIPPED_RULE_KEY = 'none';

const SKIPPED_RULE_KEY_MESSAGE =
  'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο ' +
  'πεζά, ψηφία, - ή _';

const SKIPPED_RULE_RESERVED_KEY_MESSAGE =
  "το key 'none' είναι δεσμευμένο για το μοντέλο (σημαίνει «κανένας κανόνας " +
  'δεν ταιριάζει») — διάλεξε άλλη τιμή';

const SKIPPED_RULE_DESCRIPTION_MESSAGE =
  'η περιγραφή του κανόνα είναι υποχρεωτική';

/**
 * Ίδια σύμβαση με το `isPresent` του `settings.types.ts`: κενό ή μόνο κενά
 * μετρά ως απόν, ώστε κενό id να μη φτάνει ποτέ στο Zoho.
 */
function isBlankTarget(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

function missingTargetMessage(key: string, field: 'folderId' | 'labelId') {
  const targetLabel = field === 'folderId' ? 'φάκελο' : 'ετικέτα';
  return (
    `ο κανόνας '${key}' χρειάζεται ${targetLabel} (${field}) — το ` +
    'disposition του το απαιτεί'
  );
}

const skippedRule = () =>
  z
    .object(
      {
        key: z
          .string(SKIPPED_RULE_KEY_MESSAGE)
          .max(32, 'το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες')
          .regex(DEPARTMENT_KEY_PATTERN, SKIPPED_RULE_KEY_MESSAGE)
          .refine(
            (key) => key !== RESERVED_SKIPPED_RULE_KEY,
            SKIPPED_RULE_RESERVED_KEY_MESSAGE,
          ),
        label: z
          .string('το όνομα του κανόνα είναι υποχρεωτικό')
          .min(1, 'το όνομα του κανόνα είναι υποχρεωτικό')
          .max(
            60,
            'το όνομα του κανόνα δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
          ),
        // Υποχρεωτική, όπως η περιγραφή τμήματος (D20): πάνω της πατά το
        // ταίριασμα του LLM.
        description: z
          .string(SKIPPED_RULE_DESCRIPTION_MESSAGE)
          .min(1, SKIPPED_RULE_DESCRIPTION_MESSAGE)
          .max(
            200,
            'η περιγραφή του κανόνα δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
          ),
        // Χωρίς default: ο κανόνας δηλώνει ρητά τι θέλει, δεν κληρονομεί το
        // move της γενικής `disposition()`.
        disposition: z.enum(DISPOSITIONS, DISPOSITION_MESSAGE),
        folderId: optionalString(),
        labelId: optionalString(),
        markAsRead: booleanValue(false),
      },
      'πρέπει να είναι κανόνας τακτοποίησης με key, όνομα, περιγραφή και έκβαση',
    )
    .superRefine((rule, ctx) => {
      const needsFolder =
        rule.disposition === 'move' || rule.disposition === 'both';
      const needsLabel =
        rule.disposition === 'label' || rule.disposition === 'both';

      if (needsFolder && isBlankTarget(rule.folderId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['folderId'],
          message: missingTargetMessage(rule.key, 'folderId'),
        });
      }
      if (needsLabel && isBlankTarget(rule.labelId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['labelId'],
          message: missingTargetMessage(rule.key, 'labelId'),
        });
      }
    });

/**
 * Η λίστα των κανόνων. Μοναδικά `key` — ίδιος λόγος με τα τμήματα: δύο ίδια
 * θα έκαναν διφορούμενο το enum που βλέπει το μοντέλο (T64).
 */
const skippedRuleList = () =>
  z
    .array(skippedRule(), 'πρέπει να είναι λίστα από κανόνες τακτοποίησης')
    .max(20, 'δεν μπορούν να οριστούν πάνω από 20 κανόνες')
    .refine(
      (rules) => new Set(rules.map((rule) => rule.key)).size === rules.length,
      'τα key των κανόνων πρέπει να είναι μοναδικά',
    )
    .default([]);

interface NumberSettingOptions {
  default: number;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
}

function boundsMessage(
  min: number | undefined,
  max: number | undefined,
): {
  minMessage: string;
  maxMessage: string;
} {
  if (min !== undefined && max !== undefined) {
    const message = `πρέπει να είναι μεταξύ ${min} και ${max}`;
    return { minMessage: message, maxMessage: message };
  }
  const minMessage =
    min === 1
      ? 'πρέπει να είναι θετικός αριθμός'
      : min === 0
        ? 'δεν μπορεί να είναι αρνητικός'
        : `πρέπει να είναι τουλάχιστον ${min}`;
  return { minMessage, maxMessage: `πρέπει να είναι το πολύ ${max}` };
}

/**
 * Παράγει **μαζί** το zod schema και το control του UI, ώστε τα όρια να μην
 * μπορούν να αποκλίνουν ανάμεσα στο validation και στη φόρμα.
 */
function numberSetting(options: NumberSettingOptions): {
  schema: z.ZodDefault<z.ZodNumber>;
  control: NumberControl;
} {
  const { minMessage, maxMessage } = boundsMessage(options.min, options.max);

  let schema = z.number('πρέπει να είναι αριθμός');
  if (options.integer !== false) {
    schema = schema.int('πρέπει να είναι ακέραιος');
  }
  if (options.min !== undefined) {
    schema = schema.min(options.min, minMessage);
  }
  if (options.max !== undefined) {
    schema = schema.max(options.max, maxMessage);
  }

  const control: NumberControl = { type: 'number' };
  if (options.min !== undefined) control.min = options.min;
  if (options.max !== undefined) control.max = options.max;
  if (options.step !== undefined) control.step = options.step;

  return { schema: schema.default(options.default), control };
}

const positiveInt = (defaultValue: number) =>
  numberSetting({ default: defaultValue, min: 1 });

const nonNegativeInt = (defaultValue: number) =>
  numberSetting({ default: defaultValue, min: 0 });

const confidenceThreshold = (defaultValue: number) =>
  numberSetting({
    default: defaultValue,
    min: 0,
    max: 1,
    step: 0.05,
    integer: false,
  });

// ── Ο ορισμός ──────────────────────────────────────────────────
export const SETTINGS_DEFINITION = {
  // ── Zoho Mail ────────────────────────────────────────────────
  zohoMailAccountId: {
    schema: requiredString(),
    env: 'ZOHO_MAIL_ACCOUNT_ID',
    group: 'zohoMail',
    control: { type: 'account-select' },
    label: 'Λογαριασμός Zoho Mail',
    help: 'Ο λογαριασμός που σαρώνεται — επιλέγεται από τη λίστα του Zoho Mail.',
    required: true,
    restartRequired: false,
  },
  zohoMailInboxFolderId: {
    schema: requiredString(),
    env: 'ZOHO_MAIL_INBOX_FOLDER_ID',
    group: 'zohoMail',
    control: { type: 'folder-select' },
    label: 'Φάκελος εισερχομένων',
    help: 'Ο φάκελος που σαρώνει ο poller.',
    required: true,
    restartRequired: false,
  },
  /**
   * ── Οι τρεις εκβάσεις (D24) ──────────────────────────────────
   *
   * Κάθε έκβαση δηλώνει **τι** γίνεται (`disposition`) και **πού**: φάκελος,
   * ετικέτα, ή και τα δύο. Οι φάκελοι-προορισμοί είναι `required: false` όχι
   * επειδή χαλάρωσε κάποια εγγύηση, αλλά επειδή το «υποχρεωτικό αν» δεν
   * εκφράζεται σε type-level σημαία: ο έλεγχος έγινε σημασιολογικός και ζει
   * στο readiness gate και στο PUT (`missingDispositionTargets`).
   *
   * Οι τρεις τριάδες είναι **οπτικά όμοιες** (disposition / φάκελος / ετικέτα)
   * και μόνο το `section` λέει σε ποια έκβαση ανήκει η καθεμία — γι' αυτό τα
   * δέκα πεδία των εκβάσεων το δηλώνουν, ενώ ο λογαριασμός, ο φάκελος
   * εισερχομένων και ο έλεγχος φακέλων στο boot μένουν έξω: είναι η πηγή και
   * μια γενική ρύθμιση, όχι έκβαση.
   */
  zohoMailReviewDisposition: {
    schema: disposition(),
    env: 'ZOHO_MAIL_REVIEW_DISPOSITION',
    group: 'zohoMail',
    section: REVIEW_SECTION,
    control: { type: 'choice', options: DISPOSITION_OPTIONS },
    label: 'Τι γίνεται με όσα χρειάζονται έλεγχο',
    help: 'Μετακίνηση σε φάκελο, ετικέτα στη θέση του, ή και τα δύο.',
    required: false,
    restartRequired: false,
  },
  zohoMailReviewFolderId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_REVIEW_FOLDER_ID',
    group: 'zohoMail',
    section: REVIEW_SECTION,
    control: { type: 'folder-select' },
    label: 'Φάκελος ανθρώπινου ελέγχου',
    help:
      'Εκεί καταλήγουν όσα μηνύματα χρειάζονται έλεγχο (NEEDS_REVIEW). ' +
      'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι move ή both.',
    required: false,
    restartRequired: false,
  },
  zohoMailReviewLabelId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_REVIEW_LABEL_ID',
    group: 'zohoMail',
    section: REVIEW_SECTION,
    control: { type: 'label-select' },
    label: 'Ετικέτα ανθρώπινου ελέγχου',
    help: 'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι label ή both.',
    required: false,
    restartRequired: false,
  },
  zohoMailTicketedDisposition: {
    schema: disposition(),
    env: 'ZOHO_MAIL_TICKETED_DISPOSITION',
    group: 'zohoMail',
    section: TICKETED_SECTION,
    control: { type: 'choice', options: DISPOSITION_OPTIONS },
    label: 'Τι γίνεται με όσα έγιναν ticket',
    help: 'Μετακίνηση σε φάκελο, ετικέτα στη θέση του, ή και τα δύο.',
    required: false,
    restartRequired: false,
  },
  zohoMailTicketedFolderId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_TICKETED_FOLDER_ID',
    group: 'zohoMail',
    section: TICKETED_SECTION,
    control: { type: 'folder-select' },
    label: 'Φάκελος όσων έγιναν ticket',
    help:
      'Εκεί καταλήγουν όσα μηνύματα δημιούργησαν ή ενημέρωσαν ticket. ' +
      'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι move ή both.',
    required: false,
    restartRequired: false,
  },
  zohoMailTicketedLabelId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_TICKETED_LABEL_ID',
    group: 'zohoMail',
    section: TICKETED_SECTION,
    control: { type: 'label-select' },
    label: 'Ετικέτα όσων έγιναν ticket',
    help: 'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι label ή both.',
    required: false,
    restartRequired: false,
  },
  zohoMailSkippedDisposition: {
    schema: disposition(),
    env: 'ZOHO_MAIL_SKIPPED_DISPOSITION',
    group: 'zohoMail',
    section: SKIPPED_SECTION,
    control: { type: 'choice', options: DISPOSITION_OPTIONS },
    label: 'Τι γίνεται με όσα παραλείφθηκαν',
    help: 'Μετακίνηση σε φάκελο, ετικέτα στη θέση του, ή και τα δύο.',
    required: false,
    restartRequired: false,
  },
  zohoMailSkippedFolderId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_SKIPPED_FOLDER_ID',
    group: 'zohoMail',
    section: SKIPPED_SECTION,
    control: { type: 'folder-select' },
    label: 'Φάκελος όσων παραλείφθηκαν',
    help:
      'Εκεί καταλήγουν τα μηνύματα που απορρίπτονται από τους κανόνες (SKIP). ' +
      'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι move ή both.',
    required: false,
    restartRequired: false,
  },
  zohoMailSkippedLabelId: {
    schema: optionalString(),
    env: 'ZOHO_MAIL_SKIPPED_LABEL_ID',
    group: 'zohoMail',
    section: SKIPPED_SECTION,
    control: { type: 'label-select' },
    label: 'Ετικέτα όσων παραλείφθηκαν',
    help: 'Χρησιμοποιείται όταν το αντίστοιχο disposition είναι label ή both.',
    required: false,
    restartRequired: false,
  },
  /**
   * D28: κανόνες τακτοποίησης SKIPPED. Κενή λίστα, `required: false` — ίδιο
   * κλειδί μετάβασης με το `zohoDeskDepartments` (D20): χωρίς κανόνες, schema,
   * prompt και έκβαση είναι ό,τι ήταν πριν.
   */
  zohoMailSkippedRules: {
    schema: skippedRuleList(),
    env: 'ZOHO_MAIL_SKIPPED_RULES',
    group: 'zohoMail',
    section: SKIPPED_SECTION,
    control: { type: 'skipped-rule-list' },
    label: 'Κανόνες τακτοποίησης όσων παραλείφθηκαν',
    help:
      'Σημασιολογικοί κανόνες για τα SKIPPED: το μοντέλο επιλέγει ποιος ' +
      'ταιριάζει και το μήνυμα παίρνει την έκβαση του κανόνα (φάκελο, ' +
      'ετικέτα, σήμανση ως διαβασμένο). Κενή λίστα σημαίνει ότι όλα τα ' +
      'SKIPPED ακολουθούν την προεπιλεγμένη έκβαση.',
    required: false,
    restartRequired: false,
  },
  zohoVerifyFoldersOnBoot: {
    schema: booleanValue(true),
    env: 'ZOHO_VERIFY_FOLDERS_ON_BOOT',
    group: 'zohoMail',
    control: { type: 'boolean' },
    label: 'Έλεγχος φακέλων στο boot',
    help: 'Επιβεβαιώνει στην εκκίνηση ότι τα folder IDs υπάρχουν (D15).',
    required: false,
    restartRequired: true,
  },

  // ── Zoho Desk ────────────────────────────────────────────────
  zohoDeskOrgId: {
    schema: requiredString(),
    env: 'ZOHO_DESK_ORG_ID',
    group: 'zohoDesk',
    control: { type: 'org-select' },
    label: 'Οργανισμός Desk',
    help: 'Συνοδεύει ως header κάθε κλήση προς το Zoho Desk.',
    required: true,
    restartRequired: false,
  },
  zohoDeskDefaultDepartmentId: {
    schema: requiredString(),
    env: 'ZOHO_DESK_DEFAULT_DEPARTMENT_ID',
    group: 'zohoDesk',
    control: { type: 'department-select' },
    label: 'Προεπιλεγμένο τμήμα',
    help: 'Το τμήμα στο οποίο δημιουργούνται τα tickets.',
    required: true,
    restartRequired: false,
  },
  /**
   * `required: false` και default `[]` — αυτό είναι το κλειδί της μετάβασης
   * του D3. Κενή λίστα σημαίνει «όπως πριν»: το μοντέλο δεν βλέπει καθόλου
   * πεδίο τμήματος και το ticket παίρνει το `zohoDeskDefaultDepartmentId`. Το
   * feature είναι opt-in· κανένα υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά
   * χωρίς ρητή ενέργεια, και κανένα δεν γίνεται UNCONFIGURED στο πρώτο boot.
   */
  zohoDeskDepartments: {
    schema: departmentMappingList(),
    env: 'ZOHO_DESK_DEPARTMENTS',
    group: 'zohoDesk',
    control: { type: 'department-mapping-list' },
    label: 'Αντιστοίχιση τμημάτων',
    help:
      'Τα τμήματα της εταιρείας και το Zoho department καθενός. Κενή λίστα ' +
      'σημαίνει ότι κάθε ticket πάει στο προεπιλεγμένο τμήμα.',
    required: false,
    restartRequired: false,
  },
  /**
   * D31 (αναθεώρηση του D13): `required: false` και default `[]` — το κλειδί
   * της μετάβασης, τρίτη φορά με το ίδιο σχήμα (μετά D20, D28). Κενή λίστα
   * σημαίνει «όπως πριν»: το μοντέλο βλέπει το `CLASSIFICATION_PRIORITIES` του
   * D13 και το `act` στέλνει την τιμή αυτούσια στο Desk, χωρίς μεταφραστικό
   * στρώμα. Κανένα υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά χωρίς ρητή
   * ενέργεια, και κανένα δεν γίνεται UNCONFIGURED στο πρώτο boot.
   */
  zohoDeskPriorities: {
    schema: priorityMappingList(),
    env: 'ZOHO_DESK_PRIORITIES',
    group: 'zohoDesk',
    control: { type: 'priority-mapping-list' },
    label: 'Αντιστοίχιση προτεραιοτήτων',
    help:
      'Τα σκαλιά προτεραιότητας που κρίνει το μοντέλο και η τιμή καθενός ' +
      'στο picklist του Zoho Desk. Κενή λίστα σημαίνει Normal, Medium, High ' +
      'όπως τα δέχεται το Desk χωρίς μετάφραση (D13).',
    required: false,
    restartRequired: false,
  },

  // ── OpenRouter ───────────────────────────────────────────────
  openRouterModel: {
    schema: requiredString(),
    env: 'OPENROUTER_MODEL',
    group: 'openRouter',
    control: { type: 'model-select' },
    label: 'Μοντέλο',
    help: 'Πρέπει να υποστηρίζει structured_outputs (D10).',
    required: true,
    restartRequired: false,
  },
  /**
   * D27: default 0, όχι το 1.0 του OpenAI-συμβατού endpoint. Η ταξινόμηση ενός
   * email αφορά απόφαση, όχι δημιουργικό κείμενο — ίδια είσοδος πρέπει να
   * δίνει ίδια απόφαση. Υψηλότερη τιμή εισάγει τυχαιότητα σε αίτημα πελάτη
   * που είτε γίνεται ticket είτε όχι.
   */
  openRouterTemperature: {
    ...numberSetting({ default: 0, min: 0, max: 2, step: 0.1, integer: false }),
    env: 'OPENROUTER_TEMPERATURE',
    group: 'openRouter',
    label: 'Θερμοκρασία μοντέλου',
    help:
      'Το 0 κάνει την ταξινόμηση αναπαραγώγιμη: ίδιο email δίνει πάντα ίδια ' +
      'απόφαση. Υψηλότερη τιμή εισάγει τυχαιότητα στη δειγματοληψία του ' +
      'μοντέλου — το εύρος 0–2 είναι αυτό του OpenAI-συμβατού API.',
    required: false,
    restartRequired: false,
  },
  openRouterAppUrl: {
    schema: optionalUrl(),
    env: 'OPENROUTER_APP_URL',
    group: 'openRouter',
    control: { type: 'text' },
    label: 'URL εφαρμογής',
    help: 'Προαιρετικό — φαίνεται στο dashboard του OpenRouter.',
    required: false,
    restartRequired: false,
  },
  openRouterAppTitle: {
    schema: textWithDefault('zoho-triage'),
    env: 'OPENROUTER_APP_TITLE',
    group: 'openRouter',
    control: { type: 'text' },
    label: 'Όνομα εφαρμογής',
    help: 'Προαιρετικό — φαίνεται στο dashboard του OpenRouter.',
    required: false,
    restartRequired: false,
  },
  openRouterVerifyModelOnBoot: {
    schema: booleanValue(true),
    env: 'OPENROUTER_VERIFY_MODEL_ON_BOOT',
    group: 'openRouter',
    control: { type: 'boolean' },
    label: 'Έλεγχος μοντέλου στο boot',
    help: 'Επιβεβαιώνει στην εκκίνηση ότι το μοντέλο έχει structured_outputs.',
    required: false,
    restartRequired: true,
  },
  openRouterEnablePromptCache: {
    schema: booleanValue(false),
    env: 'OPENROUTER_ENABLE_PROMPT_CACHE',
    group: 'openRouter',
    control: { type: 'boolean' },
    label: 'Prompt caching',
    help: 'Μόνο σε μοντέλα που υποστηρίζουν cache_control.',
    required: false,
    restartRequired: false,
  },

  // ── Ταξινόμηση ───────────────────────────────────────────────
  llmSupportConfidenceThreshold: {
    ...confidenceThreshold(0.75),
    env: 'LLM_SUPPORT_CONFIDENCE_THRESHOLD',
    group: 'classification',
    label: 'Κατώφλι εμπιστοσύνης για SUPPORT',
    help: 'Κάτω από αυτό, το μήνυμα πάει για ανθρώπινο έλεγχο.',
    required: false,
    restartRequired: false,
  },
  llmNotSupportConfidenceThreshold: {
    ...confidenceThreshold(0.85),
    env: 'LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD',
    group: 'classification',
    label: 'Κατώφλι εμπιστοσύνης για NOT_SUPPORT',
    help: 'Υψηλότερο κατώφλι: η απόρριψη κοστίζει περισσότερο από τον έλεγχο.',
    required: false,
    restartRequired: false,
  },
  /**
   * Χαμηλότερο από το 0.75 του support: η λάθος διαλογή τμήματος είναι
   * ενοχλητική αλλά διορθώνεται με ένα κλικ — το χαμένο ticket όχι.
   */
  llmDepartmentConfidenceThreshold: {
    ...confidenceThreshold(0.7),
    env: 'LLM_DEPARTMENT_CONFIDENCE_THRESHOLD',
    group: 'classification',
    label: 'Κατώφλι εμπιστοσύνης για την επιλογή τμήματος',
    help:
      'Κάτω από αυτό δεν δημιουργείται ticket: το μήνυμα πηγαίνει σε ' +
      'NEEDS_REVIEW για ανθρώπινη κρίση.',
    required: false,
    restartRequired: false,
  },
  /** D28: κάτω από αυτό, ή με `skippedRule: none`, ισχύει η προεπιλεγμένη έκβαση. */
  llmSkippedRuleConfidenceThreshold: {
    ...confidenceThreshold(0.7),
    env: 'LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD',
    group: 'classification',
    label: 'Κατώφλι εμπιστοσύνης για το ταίριασμα κανόνα τακτοποίησης',
    help:
      'Κάτω από αυτό το μήνυμα μένει SKIP με την προεπιλεγμένη έκβαση — ' +
      'δεν πηγαίνει σε ανθρώπινο έλεγχο (D28).',
    required: false,
    restartRequired: false,
  },
  llmCircuitBreakerFailures: {
    ...positiveInt(5),
    env: 'LLM_CIRCUIT_BREAKER_FAILURES',
    group: 'classification',
    label: 'Αποτυχίες πριν ανοίξει ο διακόπτης',
    required: false,
    restartRequired: false,
  },
  llmCircuitBreakerCooldownMs: {
    ...positiveInt(600000),
    env: 'LLM_CIRCUIT_BREAKER_COOLDOWN_MS',
    group: 'classification',
    label: 'Χρόνος αναμονής του διακόπτη (ms)',
    required: false,
    restartRequired: false,
  },

  // ── Συλλογή μηνυμάτων ────────────────────────────────────────
  pollerEnabled: {
    schema: booleanValue(true),
    env: 'POLLER_ENABLED',
    group: 'ingestion',
    control: { type: 'boolean' },
    label: 'Ενεργός poller',
    help: 'Όταν είναι κλειστός, το instance δεν σαρώνει εισερχόμενα.',
    required: false,
    restartRequired: false,
  },
  pollIntervalSeconds: {
    ...positiveInt(90),
    env: 'POLL_INTERVAL_SECONDS',
    group: 'ingestion',
    label: 'Συχνότητα σάρωσης (δευτ.)',
    required: false,
    restartRequired: false,
  },
  pollPageSize: {
    ...positiveInt(50),
    env: 'POLL_PAGE_SIZE',
    group: 'ingestion',
    label: 'Μηνύματα ανά σελίδα',
    required: false,
    restartRequired: false,
  },
  pollMaxPages: {
    ...positiveInt(20),
    env: 'POLL_MAX_PAGES',
    group: 'ingestion',
    label: 'Μέγιστες σελίδες ανά κύκλο',
    required: false,
    restartRequired: false,
  },
  pollOverlapMinutes: {
    ...nonNegativeInt(10),
    env: 'POLL_OVERLAP_MINUTES',
    group: 'ingestion',
    label: 'Επικάλυψη watermark (λεπτά)',
    help: 'Πόσο πίσω ξαναδιαβάζει ο poller, ώστε να μη χάνονται μηνύματα.',
    required: false,
    restartRequired: false,
  },
  claimReaperStaleMinutes: {
    ...positiveInt(15),
    env: 'CLAIM_REAPER_STALE_MINUTES',
    group: 'ingestion',
    label: 'Όριο εγκατάλειψης claim (λεπτά)',
    required: false,
    restartRequired: false,
  },
  claimReaperMaxAttempts: {
    ...positiveInt(5),
    env: 'CLAIM_REAPER_MAX_ATTEMPTS',
    group: 'ingestion',
    label: 'Μέγιστες ανακτήσεις ανά μήνυμα',
    help: 'Πάνω από τόσες, το μήνυμα γίνεται FAILED αντί για ατέρμονο retry.',
    required: false,
    restartRequired: false,
  },

  // ── Επεξεργασία ──────────────────────────────────────────────
  shadowMode: {
    schema: booleanValue(true),
    env: 'SHADOW_MODE',
    group: 'pipeline',
    control: { type: 'boolean' },
    label: 'Shadow mode',
    help: 'Καταγράφει αποφάσεις χωρίς να δημιουργεί tickets ή να μετακινεί μηνύματα.',
    required: false,
    restartRequired: false,
  },
  /**
   * D29: τρίτο σκαλί ανάμεσα στο shadow mode και την πλήρη λειτουργία —
   * κόβει μόνο τις εγγραφές προς το Zoho Desk. Default `true`, ίδιο κλειδί
   * μετάβασης με το D20/D28: κενό σημαίνει «όπως πριν», το fail-safe σκέλος
   * το καλύπτει ήδη το `shadowMode`.
   */
  deskWritesEnabled: {
    schema: booleanValue(true),
    env: 'DESK_WRITES_ENABLED',
    group: 'pipeline',
    control: { type: 'boolean' },
    label: 'Εγγραφές στο Zoho Desk',
    help:
      'Όταν είναι κλειστό, τα μηνύματα ταξινομούνται και σημαίνονται ' +
      'κανονικά στο Zoho Mail, αλλά δεν δημιουργείται ticket στο Zoho ' +
      'Desk. Χρήσιμο για δοκιμή της διαλογής πριν την πλήρη λειτουργία.',
    required: false,
    restartRequired: false,
  },
  maxContentChars: {
    ...positiveInt(6000),
    env: 'MAX_CONTENT_CHARS',
    group: 'pipeline',
    label: 'Μέγιστοι χαρακτήρες κειμένου',
    help: 'Πόσο κείμενο του μηνύματος φτάνει στο μοντέλο.',
    required: false,
    restartRequired: false,
  },

  // ── Κανόνες ──────────────────────────────────────────────────
  blockedDomains: {
    schema: stringList([]),
    env: 'BLOCKED_DOMAINS',
    group: 'rules',
    control: { type: 'string-list' },
    label: 'Αποκλεισμένα domains',
    help: 'Το matching πιάνει και subdomains.',
    required: false,
    restartRequired: false,
  },
  dropSenders: {
    schema: stringList([
      'noreply@',
      'no-reply@',
      'mailer-daemon@',
      'postmaster@',
      'bounce@',
    ]),
    env: 'DROP_SENDERS',
    group: 'rules',
    control: { type: 'string-list' },
    label: 'Αποστολείς προς απόρριψη',
    help: 'Ταιριάζει σε πρόθεμα της διεύθυνσης του αποστολέα.',
    required: false,
    restartRequired: false,
  },

  // ── Διαχείριση ───────────────────────────────────────────────
  metricsRequireAuth: {
    schema: booleanValue(true),
    env: 'METRICS_REQUIRE_AUTH',
    group: 'admin',
    control: { type: 'boolean' },
    label: 'Το /metrics απαιτεί bearer token',
    required: false,
    restartRequired: false,
  },
} as const satisfies Record<string, SettingDefinition>;

/**
 * Το `SettingKey` έρχεται από το shared, αλλά τα κλειδιά ορίζονται **εδώ**:
 * αν οι δύο λίστες αποκλίνουν, η assertion σπάει το build πριν προλάβει να
 * αποκλίνει η φόρμα του UI από το validation του API.
 */
const _settingKeysAgree: Exact<keyof typeof SETTINGS_DEFINITION, SettingKey> =
  true;
void _settingKeysAgree;

export const SETTING_KEYS = Object.keys(SETTINGS_DEFINITION) as SettingKey[];

// ── Παράγωγα ───────────────────────────────────────────────────
type SettingsShape = {
  [K in SettingKey]: (typeof SETTINGS_DEFINITION)[K]['schema'];
};

const settingsShape = Object.fromEntries(
  SETTING_KEYS.map((key) => [key, SETTINGS_DEFINITION[key].schema]),
) as SettingsShape;

/** Το zod object των λειτουργικών ρυθμίσεων — validation του API (T31). */
export const settingsSchema = z.object(settingsShape);

export type Settings = z.infer<typeof settingsSchema>;

/**
 * Οι ρυθμίσεις χωρίς λογικό default: η απουσία τους αφήνει το σύστημα
 * αρύθμιστο. Η λίστα ορίζει την κατάσταση `UNCONFIGURED` του D18.
 */
export const REQUIRED_SETTINGS: readonly SettingKey[] = SETTING_KEYS.filter(
  (key) => SETTINGS_DEFINITION[key].required,
);

/**
 * Η default τιμή κάθε ρύθμισης, όπως τη δηλώνει το ίδιο της το zod: parse του
 * `undefined` επιστρέφει το default όπου υπάρχει. Καμία δεύτερη γραφή των
 * τιμών — μία πηγή, το `SETTINGS_DEFINITION`.
 */
function defaultOf(key: SettingKey): unknown {
  const result = SETTINGS_DEFINITION[key].schema.safeParse(undefined);
  return result.success ? result.data : undefined;
}

export const SETTINGS_DEFAULTS: Readonly<Partial<Settings>> = Object.freeze(
  Object.fromEntries(
    SETTING_KEYS.map((key) => [key, defaultOf(key)]).filter(
      ([, value]) => value !== undefined,
    ),
  ) as Partial<Settings>,
);

/** `'POLL_PAGE_SIZE' → 'pollPageSize'` — το fallback του D17 (T28). */
export const ENV_TO_SETTING: Readonly<Record<string, SettingKey>> =
  Object.freeze(
    Object.fromEntries(
      SETTING_KEYS.map((key) => [SETTINGS_DEFINITION[key].env, key]),
    ) as Record<string, SettingKey>,
  );

function formFieldOf(key: SettingKey): SettingsFormField {
  const definition = SETTINGS_DEFINITION[key];
  const field: SettingsFormField = {
    key,
    label: definition.label,
    group: definition.group,
    control: { ...definition.control },
    env: definition.env,
    required: definition.required,
    restartRequired: definition.restartRequired,
  };
  if ('help' in definition) field.help = definition.help;
  if ('section' in definition) field.section = definition.section;
  const defaultValue = defaultOf(key);
  if (defaultValue !== undefined) field.default = defaultValue;
  return field;
}

/**
 * Ό,τι επιστρέφει το `GET /admin/settings/schema` (T31): μόνο σειριοποιήσιμα
 * δεδομένα — κανένα zod object, καμία συνάρτηση δεν διαρρέει προς το UI.
 */
export const SETTINGS_FORM_SCHEMA: SettingsFormSchema = {
  groups: SETTING_GROUPS.map((group) => ({ ...group })),
  fields: SETTING_KEYS.map(formFieldOf),
};

export interface EnvSettingIssue {
  setting: SettingKey;
  env: string;
  message: string;
}

export interface SettingsFromEnv {
  values: Partial<Settings>;
  issues: EnvSettingIssue[];
}

/**
 * Το env δίνει πάντα strings· η ρύθμιση θέλει τον τελικό της τύπο. Η
 * μετατροπή οδηγείται από το `control.type`, ώστε να μη χρειάζεται δεύτερο
 * zod schema ανά ρύθμιση — οι κανόνες validation μένουν ένας.
 *
 * Ό,τι δεν μετατρέπεται μένει ως έχει: το zod θα το απορρίψει με το δικό του
 * μήνυμα (π.χ. `SHADOW_MODE=ναι`).
 */
function coerceEnvValue(control: SettingControl, raw: string): unknown {
  switch (control.type) {
    case 'number':
      return Number(raw);
    case 'boolean':
      return raw === 'true' ? true : raw === 'false' ? false : raw;
    // Στο `.env` οι λίστες είναι comma-separated· το split είναι η **μόνη**
    // θέση όπου επιβιώνει αυτή η γραφή (το API στέλνει array).
    case 'string-list':
      return raw.split(',');
    // Λίστα αντικειμένων: μόνο το JSON την περιγράφει. Άκυρο JSON δεν πετά —
    // επιστρέφεται αυτούσιο και το zod το απορρίπτει με το δικό του μήνυμα,
    // ώστε ο `SettingsService` να βγάλει warn αντί να πέσει το boot (D18).
    case 'department-mapping-list':
    case 'skipped-rule-list':
    case 'priority-mapping-list':
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    default:
      return raw;
  }
}

/**
 * Διαβάζει όσες λειτουργικές ρυθμίσεις υπάρχουν στο περιβάλλον, περασμένες
 * από το ίδιο zod με το API. Κενή ή απούσα μεταβλητή σημαίνει «δεν ορίστηκε»
 * — πέφτει στο επόμενο σκαλί της αλυσίδας (default), δεν είναι λάθος.
 *
 * Δεν πετά ποτέ: κάθε άκυρη τιμή επιστρέφεται ως issue ώστε ο καλών να
 * αποφασίσει (T28: warn + default, χωρίς crash στο boot — D18).
 */
export function readSettingsFromEnv(
  raw: Record<string, string | undefined>,
): SettingsFromEnv {
  const values: Record<string, unknown> = {};
  const issues: EnvSettingIssue[] = [];

  for (const key of SETTING_KEYS) {
    const definition = SETTINGS_DEFINITION[key];
    const rawValue = raw[definition.env];
    if (rawValue === undefined || rawValue === '') continue;

    const result = definition.schema.safeParse(
      coerceEnvValue(definition.control, rawValue),
    );
    if (result.success) {
      values[key] = result.data;
      continue;
    }
    for (const issue of result.error.issues) {
      issues.push({
        setting: key,
        env: definition.env,
        message: issue.message,
      });
    }
  }

  return { values: values, issues };
}
