import { z } from 'zod';
import {
  CLASSIFICATION_CATEGORIES,
  CLASSIFICATION_PRIORITIES,
  type ClassificationCategory,
  type ClassificationPriority,
  type ClassificationResult,
  type DepartmentMapping,
  type PriorityMapping,
  type SkippedRule,
} from '@auto-tickets/shared';

/**
 * Το συμβόλαιο με το LLM. **Μία πηγή αλήθειας**: το zod object από κάτω
 * παράγει και το JSON Schema που στέλνεται στο `response_format`, ώστε να μην
 * μπορούν τα δύο να αποκλίνουν.
 *
 * Το συμβόλαιο **δεν είναι σταθερό**: η λίστα τμημάτων είναι ρύθμιση (T37),
 * άρα το schema χτίζεται ανά κλήση από το snapshot του job (D17/D20). Κενή
 * λίστα δίνει ακριβώς το schema που ίσχυε πριν το T38 — αυτή είναι η εγγύηση
 * της αβλαβούς μετάβασης.
 */

/**
 * Το taxonomy (D4) και το picklist προτεραιοτήτων (D13) ζουν ως τιμές στο
 * `@auto-tickets/shared` (T41): ταξιδεύουν μέσα στο `ClassificationResult`, άρα
 * τα διαβάζει και το UI. Το zod από κάτω τα καταναλώνει — μία λίστα, ένα
 * validation.
 */
export {
  CLASSIFICATION_CATEGORIES,
  CLASSIFICATION_PRIORITIES,
  type ClassificationCategory,
  type ClassificationPriority,
};

/**
 * Οι περιγραφές περνούν αυτούσιες και στο system prompt και στο
 * `description` του JSON Schema — το μοντέλο δεν καλείται ποτέ να μαντέψει τι
 * σημαίνει ένα slug.
 */
export const CATEGORY_DESCRIPTIONS: Readonly<
  Record<ClassificationCategory, string>
> = {
  hosting: 'φιλοξενία, πόροι, μεταφορά site',
  domains: 'κατοχύρωση, ανανέωση, μεταφορά domain',
  email: 'λογαριασμοί email, ρυθμίσεις, deliverability',
  ssl: 'πιστοποιητικά, εγκατάσταση, ανανέωση',
  website: 'προβλήματα ιστοσελίδας, CMS, downtime',
  billing: 'τιμολόγηση, πληρωμές, συνδρομές',
  technical: 'τεχνικά που δεν εμπίπτουν αλλού',
  other: 'δεν ταιριάζει σε καμία κατηγορία',
};

/** Τα όρια μήκους· ο `sanitizer` κόβει στα ίδια νούμερα. */
export const CLASSIFICATION_LIMITS = {
  reasoning: 300,
  suggestedSubject: 120,
  summary: 500,
} as const;

/** Όνομα του schema στο `response_format.json_schema.name`. */
export const CLASSIFICATION_SCHEMA_NAME = 'email_classification';

/**
 * Η δεσμευμένη τιμή του `skippedRule` (D28): «κανένας κανόνας δεν ταιριάζει».
 *
 * Είναι τιμή του enum και όχι απουσία πεδίου, γιατί το strict structured
 * output απαιτεί **όλα** τα πεδία στο `required` — το μοντέλο πρέπει να έχει
 * τρόπο να πει «κανένας» χωρίς να παραβεί το schema. Το `settings.schema.ts`
 * απορρίπτει κανόνα με αυτό το `key`, ώστε να μην υπάρχει ποτέ αμφισημία.
 */
export const SKIPPED_RULE_NONE = 'none';

const categoryLegend = CLASSIFICATION_CATEGORIES.map(
  (category) => `${category} = ${CATEGORY_DESCRIPTIONS[category]}`,
).join(' | ');

/**
 * Ο τύπος του πεδίου `priority`, **ίδιος και στις δύο διαμορφώσεις**: enum
 * πάνω σε `string`, γιατί τα `key` της ρύθμισης (D31) δεν είναι γνωστά τη
 * στιγμή της μεταγλώττισης. Δεν είναι καλλωπισμός ότι το `BASE_PRIORITY`
 * δηλώνεται με αυτόν και όχι με τον στενό του τύπο: αν οι δύο διαμορφώσεις
 * είχαν **διαφορετικό** τύπο στο ίδιο πεδίο, ο συμπερασμός του
 * {@link buildClassificationSchema} θα διασπόταν σε union δύο schemas, και τα
 * προαιρετικά πεδία των άλλων δύο λιστών θα κατέληγαν `unknown` — ακριβώς η
 * ζημιά που έκρυβε το παλιό `as unknown as` του {@link priorityField}.
 */
type PriorityField = z.ZodEnum<Record<string, string>>;

/**
 * Η προεπιλογή του D13, όταν η `zohoDeskPriorities` είναι κενή: το picklist
 * που είδε το discovery, με τη διατύπωση που το μοντέλο διαβάζει από το T13.
 * Ο **runtime** έλεγχος παραμένει στενός (μόνο οι τρεις τιμές περνούν το zod)·
 * μόνο ο τύπος πλαταίνει.
 */
const BASE_PRIORITY: PriorityField = z
  .enum(CLASSIFICATION_PRIORITIES, {
    error: () => 'πρέπει να είναι Normal, Medium ή High',
  })
  .describe(
    'Προτεραιότητα: Normal για συνήθη αιτήματα, Medium όταν επηρεάζεται η εργασία του πελάτη, High σε πλήρη διακοπή ή ζήτημα ασφαλείας.',
  );

/**
 * Τα πεδία που υπάρχουν **πάντα**, ανεξάρτητα από το αν ο διαχειριστής έχει
 * ορίσει τμήματα. Τα zod schemas είναι immutable, οπότε το shape χτίζεται μία
 * φορά και μοιράζεται σε κάθε κλήση του builder.
 */
const BASE_SHAPE = {
  isSupportRequest: z
    .boolean()
    .describe(
      'true αν το email είναι αίτημα υποστήριξης από πελάτη που χρειάζεται ticket.',
    ),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe(
      'Βαθμός βεβαιότητας για το isSupportRequest, δεκαδικός από 0 έως 1.',
    ),
  reasoning: z
    .string()
    .max(CLASSIFICATION_LIMITS.reasoning)
    .describe(
      `Σύντομη αιτιολόγηση της απόφασης στα ελληνικά, έως ${CLASSIFICATION_LIMITS.reasoning} χαρακτήρες.`,
    ),
  category: z
    .enum(CLASSIFICATION_CATEGORIES, {
      error: () => 'δεν ανήκει στο taxonomy κατηγοριών',
    })
    .describe(`Κατηγορία αιτήματος. Σημασία κάθε τιμής: ${categoryLegend}.`),
  priority: BASE_PRIORITY,
  suggestedSubject: z
    .string()
    .max(CLASSIFICATION_LIMITS.suggestedSubject)
    .describe(
      `Προτεινόμενος τίτλος ticket στη γλώσσα του email, μία γραμμή, έως ${CLASSIFICATION_LIMITS.suggestedSubject} χαρακτήρες.`,
    ),
  summary: z
    .string()
    .max(CLASSIFICATION_LIMITS.summary)
    .describe(
      `Περίληψη του αιτήματος στη γλώσσα του email, έως ${CLASSIFICATION_LIMITS.summary} χαρακτήρες.`,
    ),
  containsCredentials: z
    .boolean()
    .describe(
      'true αν το κείμενο περιέχει ή φαίνεται να περιέχει διαπιστευτήρια, κλειδιά ή άλλα μυστικά.',
    ),
};

/**
 * Το schema της διαμόρφωσης «καμία ρύθμιση τμημάτων» — υπάρχει ως const μόνο
 * για να παραχθεί από αυτό ο τύπος `Classification`.
 */
const BASE_SCHEMA = z.strictObject(BASE_SHAPE);

/**
 * `strictObject` (όχι απλό `object`): άγνωστο κλειδί → **απόρριψη**, όχι
 * σιωπηλή αγνόηση. Με `strict: true` structured output το μοντέλο δεν πρέπει
 * να παράγει ποτέ πεδία εκτός συμβολαίου. Αν το κάνει, κάτι έχει σπάσει και
 * το θέλουμε ορατό ως schema-miss → `NEEDS_REVIEW`, όχι σιωπηλά καταπιωμένο.
 *
 * Το ίδιο ισχύει και για το `department`: μοντέλο που το επιστρέφει ενώ δεν
 * έχουν οριστεί τμήματα, ή με τιμή εκτός enum, πέφτει εδώ. Δεν χρειάζεται
 * δεύτερο δίχτυ αλλού. Το `skippedRule` (D28) ακολουθεί τον ίδιο κανόνα.
 *
 * Οι τρεις λίστες είναι **ανεξάρτητες** μεταξύ τους: κάθε συνδυασμός κενού και
 * μη κενού είναι έγκυρη διαμόρφωση, και μόνο ο συνδυασμός «και οι τρεις κενές»
 * δίνει το schema που ίσχυε πριν.
 *
 * Οι δύο πρώτες λίστες **προσθέτουν** πεδία· η τρίτη όχι. Το `priority` (D31)
 * υπάρχει πάντα και αλλάζει μόνο το enum του, οπότε δεν πολλαπλασιάζει τις
 * διαμορφώσεις: αντικαθίσταται στη θέση του μέσα στο `BASE_SHAPE`.
 */
export function buildClassificationSchema(
  departments: readonly DepartmentMapping[],
  skippedRules: readonly SkippedRule[] = [],
  priorities: readonly PriorityMapping[] = [],
) {
  const hasDepartments = departments.length > 0;
  const hasRules = skippedRules.length > 0;
  const hasPriorities = priorities.length > 0;

  if (!hasDepartments && !hasRules && !hasPriorities) {
    return BASE_SCHEMA;
  }

  return z.strictObject({
    ...BASE_SHAPE,
    // Το spread **δεν** μετακινεί το πεδίο: το `priority` κρατά τη θέση που
    // έχει στο `BASE_SHAPE`, άρα και τη σειρά των properties του JSON Schema.
    // Αλλάζει μόνο το enum που βλέπει το μοντέλο.
    ...(hasPriorities ? { priority: priorityField(priorities) } : {}),
    ...(hasDepartments ? departmentShape(departments) : {}),
    ...(hasRules ? skippedRuleShape(skippedRules) : {}),
  });
}

/**
 * Το enum των `key` της ρύθμισης, με τις περιγραφές τους (D31, αναθεώρηση του
 * D13). **Ποτέ** το `zohoPriority`: η τιμή του Desk δεν λέει τίποτα στο
 * μοντέλο και προσκαλεί παραίσθηση, ακριβώς όπως το `zohoDepartmentId`. Η
 * μετάφραση `key` → `zohoPriority` γίνεται ντετερμινιστικά στο `act` stage.
 *
 * Ο τύπος επιστροφής είναι το {@link PriorityField} — ο **ίδιος** με του
 * `BASE_SHAPE.priority`. Το `as unknown as` που γεφύρωνε τη διαφορά έφυγε
 * (D31, «ο τύπος οφείλει να λέει την αλήθεια»): το πεδίο `priority` είναι
 * πλέον `string` και στο wire contract και στο {@link Classification}, οπότε
 * δεν υπάρχει διαφορά να κρυφτεί. Το runtime το κρίνει το zod, εδώ.
 */
function priorityField(priorities: readonly PriorityMapping[]): PriorityField {
  const keys = priorities.map((priority) => priority.key);
  const legend = priorities
    .map((priority) => `${priority.key} = ${priority.description}`)
    .join(' | ');

  return z
    .enum(keys as [string, ...string[]], {
      error: () => 'δεν ανήκει στις ορισμένες προτεραιότητες',
    })
    .describe(`Προτεραιότητα του αιτήματος. Σημασία κάθε τιμής: ${legend}.`);
}

function departmentShape(departments: readonly DepartmentMapping[]) {
  const keys = departments.map((department) => department.key);
  const legend = departments
    .map((department) => `${department.key} = ${department.description}`)
    .join(' | ');

  return {
    /**
     * Τα `key`, **ποτέ** τα Zoho IDs: ένα ID 18 ψηφίων δεν φέρει νόημα για το
     * μοντέλο και προσκαλεί παραίσθηση. Η αντιστοίχιση key → Zoho department
     * γίνεται στον κώδικά μας, όπου είναι ντετερμινιστική.
     */
    department: z
      .enum(keys as [string, ...string[]], {
        error: () => 'δεν ανήκει στα ορισμένα τμήματα',
      })
      .describe(
        `Το τμήμα που πρέπει να χειριστεί το αίτημα. Σημασία κάθε τιμής: ${legend}.`,
      ),
    departmentConfidence: z
      .number()
      .min(0)
      .max(1)
      .describe(
        'Βαθμός βεβαιότητας για την επιλογή τμήματος, δεκαδικός από 0 έως 1.',
      ),
  };
}

/**
 * Το ίδιο μοτίβο με τα τμήματα, ένα επίπεδο πιο κάτω: το μοντέλο βλέπει `key`
 * και `description`, ποτέ folder ή label IDs — η μετάφραση σε έκβαση γίνεται
 * ντετερμινιστικά στον κώδικά μας, από το ίδιο snapshot (D28).
 */
function skippedRuleShape(skippedRules: readonly SkippedRule[]) {
  const keys = [
    ...skippedRules.map((rule) => rule.key),
    // Το `none` **τελευταίο**: η σειρά των κανόνων είναι του διαχειριστή, και η
    // δεσμευμένη τιμή δεν παρεμβάλλεται σε αυτήν.
    SKIPPED_RULE_NONE,
  ];
  const legend = skippedRules
    .map((rule) => `${rule.key} = ${rule.description}`)
    .join(' | ');

  return {
    skippedRule: z
      .enum(keys as [string, ...string[]], {
        error: () => 'δεν ανήκει στους ορισμένους κανόνες τακτοποίησης',
      })
      .describe(
        `Ο κανόνας τακτοποίησης που ταιριάζει σε email που ΔΕΝ είναι αίτημα ` +
          `υποστήριξης. Σημασία κάθε τιμής: ${legend}. Δώσε ` +
          `${SKIPPED_RULE_NONE} όταν κανένας κανόνας δεν ταιριάζει ή όταν το ` +
          `email είναι αίτημα υποστήριξης.`,
      ),
    skippedRuleConfidence: z
      .number()
      .min(0)
      .max(1)
      .describe(
        'Βαθμός βεβαιότητας για την επιλογή κανόνα τακτοποίησης, δεκαδικός από 0 έως 1.',
      ),
  };
}

/**
 * Υπερσύνολο όλων των διαμορφώσεων: τα δυναμικά πεδία είναι **προαιρετικά**
 * στον τύπο ώστε οι καταναλωτές να μεταγλωττίζονται με κάθε συνδυασμό
 * ρυθμίσεων. Στο runtime την παρουσία τους την κρίνει το schema.
 *
 * Το `priority` έρχεται από το `z.infer` ως **`string`** (D31): το enum της
 * ρύθμισης χτίζεται από `key` που κανείς δεν ξέρει τη στιγμή της
 * μεταγλώττισης, οπότε ο στενός τύπος θα περιέγραφε **μόνο** τη διαμόρφωση της
 * κενής λίστας — αυτή ακριβώς τη διαφορά έκρυβε το `as unknown as` του
 * {@link priorityField}.
 */
export type Classification = z.infer<typeof BASE_SCHEMA> & {
  department?: string;
  departmentConfidence?: number;
  skippedRule?: string;
  skippedRuleConfidence?: number;
};

/**
 * Ο zod-derived τύπος και η wire μορφή του `@auto-tickets/shared` είναι το ίδιο
 * πράγμα — και προς τις δύο κατευθύνσεις. Πηγή αλήθειας μένει το zod εδώ· η
 * assertion φροντίζει ώστε μια αλλαγή του συμβολαίου που δεν περάσει στο
 * shared (ή το ανάποδο) να σπάει **compile**, όχι το UI στο runtime.
 */
const _classificationIsWire = (value: Classification): ClassificationResult =>
  value;
const _wireIsClassification = (value: ClassificationResult): Classification =>
  value;
void _classificationIsWire;
void _wireIsClassification;

export interface StrictJsonSchema {
  readonly type: 'object';
  readonly properties: Record<string, Record<string, unknown>>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

/**
 * Keywords που το `strict: true` structured output των OpenAI-compatible
 * endpoints (άρα και του OpenRouter) **δεν** δέχεται· η παρουσία τους
 * επιστρέφει 400 αντί για ταξινόμηση. Τα όρια δεν χάνονται: περνούν στα
 * `description` (πιο πάνω) και επιβάλλονται ούτως ή άλλως από το zod κατά το
 * parsing της απάντησης.
 */
const UNSUPPORTED_STRICT_KEYWORDS: ReadonlySet<string> = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'default',
]);

/**
 * Αφαιρεί τα μη υποστηριζόμενα keywords και επιβάλλει, σε κάθε επίπεδο,
 * `additionalProperties: false` και **όλα** τα πεδία στο `required` — τις δύο
 * απαιτήσεις του strict mode. Ο μετασχηματισμός είναι προγραμματιστικός: το
 * schema παραμένει μία πηγή αλήθειας.
 */
function toStrictJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(toStrictJsonSchema);
  }

  if (node === null || typeof node !== 'object') {
    return node;
  }

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (UNSUPPORTED_STRICT_KEYWORDS.has(key)) {
      continue;
    }
    result[key] = toStrictJsonSchema(value);
  }

  const properties = result.properties;
  if (
    result.type === 'object' &&
    properties !== null &&
    typeof properties === 'object'
  ) {
    result.additionalProperties = false;
    result.required = Object.keys(properties);
  }

  return result;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Το JSON Schema για το `response_format` του OpenRouter — παράγεται από το
 * zod schema των **ίδιων** ρυθμίσεων, δεν γράφεται στο χέρι.
 *
 * Χωρίς cache: ένα `z.toJSONSchema` ανά job κοστίζει ασύγκριτα λιγότερο από
 * την κλήση HTTP που ακολουθεί, ενώ ένα παγκόσμιο cache θα κρατούσε ζωντανό
 * το schema μιας ρύθμισης που άλλαξε.
 */
export function buildClassificationJsonSchema(
  departments: readonly DepartmentMapping[],
  skippedRules: readonly SkippedRule[] = [],
  priorities: readonly PriorityMapping[] = [],
): StrictJsonSchema {
  return deepFreeze(
    toStrictJsonSchema(
      z.toJSONSchema(
        buildClassificationSchema(departments, skippedRules, priorities),
        { io: 'output' },
      ),
    ) as StrictJsonSchema,
  );
}
