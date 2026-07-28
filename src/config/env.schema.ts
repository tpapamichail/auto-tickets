import { z } from 'zod';

/**
 * Πηγή αλήθειας: `.env.example` (root). Κάθε μεταβλητή εκεί έχει
 * αντίστοιχο πεδίο εδώ. Χωρίς default σημαίνει: το app κάνει crash στο
 * boot αν λείπει — ΚΑΜΙΑ σιωπηλή default τιμή σε secrets/IDs.
 */

const nonEmptyString = (message = 'είναι υποχρεωτικό πεδίο') =>
  z.string(message).min(1, message);

const booleanFromString = (defaultValue?: 'true' | 'false') => {
  const base = z.enum(['true', 'false'], {
    error: () => 'πρέπει να είναι "true" ή "false"',
  });
  const withDefault =
    defaultValue === undefined ? base : base.default(defaultValue);
  return withDefault.transform((value) => value === 'true');
};

const commaSeparatedList = (defaultValue = '') =>
  z
    .string()
    .default(defaultValue)
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0),
    );

const positiveInt = (defaultValue: number) =>
  z.coerce
    .number('πρέπει να είναι αριθμός')
    .int('πρέπει να είναι ακέραιος')
    .positive('πρέπει να είναι θετικός αριθμός')
    .default(defaultValue);

const nonNegativeInt = (defaultValue: number) =>
  z.coerce
    .number('πρέπει να είναι αριθμός')
    .int('πρέπει να είναι ακέραιος')
    .nonnegative('δεν μπορεί να είναι αρνητικός')
    .default(defaultValue);

const confidenceThreshold = (defaultValue: number) =>
  z.coerce
    .number('πρέπει να είναι αριθμός')
    .min(0, 'πρέπει να είναι μεταξύ 0 και 1')
    .max(1, 'πρέπει να είναι μεταξύ 0 και 1')
    .default(defaultValue);

const requiredUrl = () => z.url({ error: () => 'πρέπει να είναι έγκυρο URL' });

const urlWithDefault = (defaultValue: string) =>
  requiredUrl().default(defaultValue);

const optionalUrl = () => requiredUrl().optional();

export const envSchema = z.object({
  // ── App ────────────────────────────────────────────────────
  NODE_ENV: z
    .enum(['development', 'test', 'production'], {
      error: () => 'πρέπει να είναι development, test ή production',
    })
    .default('development'),
  PORT: positiveInt(3000),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'], {
      error: () =>
        'πρέπει να είναι έγκυρο pino level: trace, debug, info, warn, error, fatal ή silent',
    })
    .default('info'),

  // ── MongoDB ────────────────────────────────────────────────
  MONGO_URI: nonEmptyString(),

  // ── Redis ──────────────────────────────────────────────────
  REDIS_HOST: nonEmptyString().default('localhost'),
  REDIS_PORT: positiveInt(6380),
  REDIS_PASSWORD: z.string().default(''),
  REDIS_TLS: booleanFromString('false'),

  // ── Zoho base URLs ─────────────────────────────────────────
  ZOHO_ACCOUNTS_BASE_URL: urlWithDefault('https://accounts.zoho.com'),
  ZOHO_MAIL_BASE_URL: urlWithDefault('https://mail.zoho.com'),
  ZOHO_DESK_BASE_URL: urlWithDefault('https://desk.zoho.com'),
  // Χωρίς όριο, ένα κρεμασμένο refresh κρατά κλειδωμένο το mutex του service
  // στο ZohoAuthService (T08) επ' αόριστον.
  ZOHO_HTTP_TIMEOUT_MS: positiveInt(15000),

  // ── Zoho OAuth (secrets — καμία default τιμή) ─────────────
  ZOHO_CLIENT_ID: nonEmptyString(),
  ZOHO_CLIENT_SECRET: nonEmptyString(),
  ZOHO_MAIL_REFRESH_TOKEN: nonEmptyString(),
  ZOHO_DESK_REFRESH_TOKEN: nonEmptyString(),

  // ── Zoho Mail — IDs ────────────────────────────────────────
  ZOHO_MAIL_ACCOUNT_ID: nonEmptyString(),
  ZOHO_MAIL_INBOX_FOLDER_ID: nonEmptyString(),
  ZOHO_MAIL_REVIEW_FOLDER_ID: nonEmptyString(),
  ZOHO_MAIL_PROCESSED_FOLDER_ID: nonEmptyString(),
  ZOHO_MAIL_SKIPPED_FOLDER_ID: nonEmptyString(),
  // D15: το app δεν δημιουργεί ποτέ φακέλους — μόνο επιβεβαιώνει στο boot ότι
  // τα παραπάνω IDs υπάρχουν. Χωρίς τον έλεγχο, ένα λάθος ID φαίνεται μόνο ως
  // αποτυχία μετακίνησης, ένα μήνυμα τη φορά.
  ZOHO_VERIFY_FOLDERS_ON_BOOT: booleanFromString('true'),

  // ── Zoho Desk — IDs ────────────────────────────────────────
  ZOHO_DESK_ORG_ID: nonEmptyString(),
  ZOHO_DESK_DEFAULT_DEPARTMENT_ID: nonEmptyString(),

  // ── Token encryption (secret) ──────────────────────────────
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .min(1, 'είναι υποχρεωτικό πεδίο')
    .regex(
      /^[0-9a-fA-F]{64}$/,
      'πρέπει να είναι hex string ακριβώς 64 χαρακτήρων (32 bytes) — π.χ. από `openssl rand -hex 32`',
    ),

  // ── OpenRouter ─────────────────────────────────────────────
  OPENROUTER_API_KEY: nonEmptyString(),
  OPENROUTER_BASE_URL: urlWithDefault('https://openrouter.ai/api/v1'),
  OPENROUTER_MODEL: nonEmptyString(),
  OPENROUTER_APP_URL: optionalUrl(),
  OPENROUTER_APP_TITLE: nonEmptyString().default('zoho-triage'),
  OPENROUTER_TIMEOUT_MS: positiveInt(30000),
  OPENROUTER_MAX_RETRIES: nonNegativeInt(2),
  OPENROUTER_VERIFY_MODEL_ON_BOOT: booleanFromString('true'),
  OPENROUTER_ENABLE_PROMPT_CACHE: booleanFromString('false'),

  // ── Κατώφλια ταξινόμησης ───────────────────────────────────
  LLM_SUPPORT_CONFIDENCE_THRESHOLD: confidenceThreshold(0.75),
  LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD: confidenceThreshold(0.85),
  LLM_CIRCUIT_BREAKER_FAILURES: positiveInt(5),
  LLM_CIRCUIT_BREAKER_COOLDOWN_MS: positiveInt(600000),

  // ── Pipeline ───────────────────────────────────────────────
  SHADOW_MODE: booleanFromString('true'),
  /**
   * Διακόπτης του κύκλου polling. Default `true`: η παραγωγή δεν χρειάζεται
   * να θυμηθεί να τον ανάψει.
   *
   * Υπάρχει επειδή από το T22 το `AppModule` φορτώνει το `IngestionModule`,
   * οπότε **κάθε** boot —και ένα e2e test ή ένα τοπικό τρέξιμο χωρίς έγκυρα
   * credentials— ξεκινά να χτυπά το πραγματικό Zoho Mail. Ο διακόπτης αφορά
   * μόνο τον poller· ο claim reaper (Mongo/Redis, καμία κλήση Zoho) μένει
   * ενεργός ώστε να μη σταματά ποτέ το δίχτυ ασφαλείας του D9.
   */
  POLLER_ENABLED: booleanFromString('true'),
  POLL_INTERVAL_SECONDS: positiveInt(90),
  POLL_PAGE_SIZE: positiveInt(50),
  POLL_MAX_PAGES: positiveInt(20),
  POLL_OVERLAP_MINUTES: nonNegativeInt(10),
  CLAIM_REAPER_STALE_MINUTES: positiveInt(15),
  // Πάνω από τόσες ανακτήσεις, το μήνυμα γίνεται FAILED αντί να ξανα-μπαίνει
  // στην ουρά επ' άπειρον (T14).
  CLAIM_REAPER_MAX_ATTEMPTS: positiveInt(5),
  QUEUE_CONCURRENCY: positiveInt(3),
  MAX_CONTENT_CHARS: positiveInt(6000),

  // ── Rule engine ────────────────────────────────────────────
  BLOCKED_DOMAINS: commaSeparatedList(''),
  DROP_SENDERS: commaSeparatedList(
    'noreply@,no-reply@,mailer-daemon@,postmaster@,bounce@',
  ),

  // ── Admin / metrics ────────────────────────────────────────
  ADMIN_BEARER_TOKEN: z
    .string()
    .min(16, 'πρέπει να έχει τουλάχιστον 16 χαρακτήρες'),
  METRICS_REQUIRE_AUTH: booleanFromString('true'),
});

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * Μετατρέπει κενά strings ('') σε undefined ώστε προαιρετικές/με-default
 * μεταβλητές να πάρουν το default τους αντί να σκάσουν ή να παρσαριστούν
 * σε λάθος τιμή (π.χ. Number('') === 0, ή coerce.boolean('') === false
 * αλλά coerce.boolean('false') === true — αποφεύγουμε το θέμα πλήρως με
 * ρητό enum 'true'/'false' πιο πάνω).
 */
function blankToUndefined(
  raw: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(raw)) {
    cleaned[key] = value === '' ? undefined : value;
  }
  return cleaned;
}

function formatZodError(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const path = issue.path.join('.') || '(root)';
    return `  - ${path}: ${issue.message}`;
  });
  return [
    `Μη έγκυρες μεταβλητές περιβάλλοντος (${error.issues.length}):`,
    ...lines,
  ].join('\n');
}

/**
 * Validate-on-boot entrypoint — περνιέται ως `validate` στο
 * `ConfigModule.forRoot()`. Αν σκάσει, το Nest crash-άρει στο bootstrap.
 * Το μήνυμα σφάλματος απαριθμεί ΟΛΑ τα λάθη ταυτόχρονα, όχι μόνο το πρώτο.
 */
export function validateEnv(
  raw: Record<string, string | undefined>,
): EnvConfig {
  const result = envSchema.safeParse(blankToUndefined(raw));
  if (!result.success) {
    throw new Error(formatZodError(result.error));
  }
  return result.data;
}
