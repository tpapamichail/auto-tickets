import { z } from 'zod';

/**
 * Το συμβόλαιο με το LLM. **Μία πηγή αλήθειας**: το zod object από κάτω
 * παράγει και το JSON Schema που στέλνεται στο `response_format`, ώστε να μην
 * μπορούν τα δύο να αποκλίνουν.
 */

/**
 * Δικό μας taxonomy (D4) — **δεν** αντιστοιχεί στο `category` picklist του
 * Desk (που έχει τα εργοστασιακά `General | Defects`). Η τιμή γράφεται στο
 * `classification_audit` και περνά στο ticket ως **tag**, ποτέ ως πεδίο.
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

/**
 * D13 — το picklist του Zoho Desk δέχεται **μόνο** αυτές τις τρεις τιμές.
 * `Low` και `Urgent` θα προκαλούσαν απόρριψη του ticket, γι' αυτό δεν
 * υπάρχουν καν ως επιλογή για το μοντέλο.
 */
export const CLASSIFICATION_PRIORITIES = ['Normal', 'Medium', 'High'] as const;

export type ClassificationPriority = (typeof CLASSIFICATION_PRIORITIES)[number];

/** Τα όρια μήκους· ο `sanitizer` κόβει στα ίδια νούμερα. */
export const CLASSIFICATION_LIMITS = {
  reasoning: 300,
  suggestedSubject: 120,
  summary: 500,
} as const;

/** Όνομα του schema στο `response_format.json_schema.name`. */
export const CLASSIFICATION_SCHEMA_NAME = 'email_classification';

const categoryLegend = CLASSIFICATION_CATEGORIES.map(
  (category) => `${category} = ${CATEGORY_DESCRIPTIONS[category]}`,
).join(' | ');

/**
 * `strictObject` (όχι απλό `object`): άγνωστο κλειδί → **απόρριψη**, όχι
 * σιωπηλή αγνόηση. Με `strict: true` structured output το μοντέλο δεν πρέπει
 * να παράγει ποτέ επιπλέον πεδία (π.χ. `department`, D3). Αν το κάνει, κάτι
 * έχει σπάσει στο συμβόλαιο και το θέλουμε ορατό ως schema-miss →
 * `NEEDS_REVIEW`, όχι σιωπηλά καταπιωμένο.
 */
export const ClassificationSchema = z.strictObject({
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
  priority: z
    .enum(CLASSIFICATION_PRIORITIES, {
      error: () => 'πρέπει να είναι Normal, Medium ή High',
    })
    .describe(
      'Προτεραιότητα: Normal για συνήθη αιτήματα, Medium όταν επηρεάζεται η εργασία του πελάτη, High σε πλήρη διακοπή ή ζήτημα ασφαλείας.',
    ),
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
});

export type Classification = z.infer<typeof ClassificationSchema>;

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
 * `ClassificationSchema`, δεν γράφεται στο χέρι.
 */
export const CLASSIFICATION_JSON_SCHEMA: StrictJsonSchema = deepFreeze(
  toStrictJsonSchema(
    z.toJSONSchema(ClassificationSchema, { io: 'output' }),
  ) as StrictJsonSchema,
);
