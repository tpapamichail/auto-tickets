import { z } from 'zod';
import { readSettingsFromEnv } from './settings.schema';

/**
 * **Μόνο οι bootstrap μεταβλητές** (D17): ό,τι χρειάζεται για να σηκωθεί η
 * εφαρμογή — runtime, υποδομή, κρυπτογραφία, secrets, region, transport και
 * το `QUEUE_CONCURRENCY` (ο worker το παίρνει στην κατασκευή του).
 *
 * Οι λειτουργικές ρυθμίσεις ζουν στο `settings.schema.ts` και δεν
 * επαναλαμβάνονται εδώ. Χωρίς default σημαίνει: το app κάνει crash στο boot
 * αν λείπει — ΚΑΜΙΑ σιωπηλή default τιμή σε secrets/IDs.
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

const urlWithDefault = (defaultValue: string) =>
  z.url({ error: () => 'πρέπει να είναι έγκυρο URL' }).default(defaultValue);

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

  // ── Token encryption (secret) ──────────────────────────────
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .min(1, 'είναι υποχρεωτικό πεδίο')
    .regex(
      /^[0-9a-fA-F]{64}$/,
      'πρέπει να είναι hex string ακριβώς 64 χαρακτήρων (32 bytes) — π.χ. από `openssl rand -hex 32`',
    ),

  // ── OpenRouter (secret, region, transport) ────────────────
  OPENROUTER_API_KEY: nonEmptyString(),
  OPENROUTER_BASE_URL: urlWithDefault('https://openrouter.ai/api/v1'),
  OPENROUTER_TIMEOUT_MS: positiveInt(30000),
  OPENROUTER_MAX_RETRIES: nonNegativeInt(2),

  // ── Worker ─────────────────────────────────────────────────
  // D17: εξαίρεση — ο worker του BullMQ παίρνει το concurrency στην
  // κατασκευή του, οπότε η αλλαγή του απαιτεί restart.
  QUEUE_CONCURRENCY: positiveInt(3),

  // ── Admin (secret) ─────────────────────────────────────────
  ADMIN_BEARER_TOKEN: z
    .string()
    .min(16, 'πρέπει να έχει τουλάχιστον 16 χαρακτήρες'),
});

/** Οι bootstrap μεταβλητές, τυποποιημένες. */
export type BootstrapEnv = z.infer<typeof envSchema>;

/**
 * Ό,τι βλέπει το `AppConfigService` — **μόνο** bootstrap (D17). Οι
 * λειτουργικές ρυθμίσεις δεν περνούν από εδώ: τις διαβάζει ο `SettingsService`
 * κατευθείαν από το περιβάλλον, ως τελευταίο fallback μετά τη Mongo.
 */
export type EnvConfig = BootstrapEnv;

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

interface EnvProblem {
  path: string;
  message: string;
}

function formatProblems(problems: EnvProblem[]): string {
  const lines = problems.map(
    (problem) => `  - ${problem.path}: ${problem.message}`,
  );
  return [
    `Μη έγκυρες μεταβλητές περιβάλλοντος (${problems.length}):`,
    ...lines,
  ].join('\n');
}

/**
 * Validate-on-boot entrypoint — περνιέται ως `validate` στο
 * `ConfigModule.forRoot()`. Αν σκάσει, το Nest crash-άρει στο bootstrap.
 * Το μήνυμα σφάλματος απαριθμεί ΟΛΑ τα λάθη ταυτόχρονα, όχι μόνο το πρώτο.
 *
 * Οι λειτουργικές ρυθμίσεις **δεν** επιστρέφονται (τις σερβίρει ο
 * `SettingsService` από τη Mongo με fallback στο env) και **δεν απαιτούνται**
 * πια στο boot (D18): η εφαρμογή σηκώνεται αρύθμιστη, το `/health/ready`
 * απαντά 503 με τη λίστα των ελλείψεων και ο `ReadinessService` κρατά poller
 * και worker σε παύση μέχρι να συμπληρωθούν. Ένα deployment χωρίς folder id
 * δεν πρέπει να εμποδίζει την ίδια την εφαρμογή που θα το όριζε να σηκωθεί.
 *
 * Ό,τι **υπάρχει** στο env εξακολουθεί να επικυρώνεται εδώ: μια λειτουργική
 * μεταβλητή με άκυρη τιμή (`POLL_PAGE_SIZE=abc`) είναι λάθος αρχείου, όχι
 * ελλιπής ρύθμιση, και δεν εκφράζεται ως `ReadinessProblem`.
 */
export function validateEnv(
  raw: Record<string, string | undefined>,
): EnvConfig {
  const cleaned = blankToUndefined(raw);
  const bootstrap = envSchema.safeParse(cleaned);
  const fromEnv = readSettingsFromEnv(cleaned);

  const problems: EnvProblem[] = [];
  if (!bootstrap.success) {
    problems.push(
      ...bootstrap.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }
  problems.push(
    ...fromEnv.issues.map((issue) => ({
      path: issue.env,
      message: issue.message,
    })),
  );

  if (!bootstrap.success || problems.length > 0) {
    throw new Error(formatProblems(problems));
  }

  return bootstrap.data;
}
