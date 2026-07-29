import { z } from 'zod';
import { ENV_TO_SETTING } from './settings.schema';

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
 *
 * Ο **τύπος** αυτός δεν αλλάζει με το T34: παραμένει μόνο bootstrap, ώστε ο
 * `AppConfigService` να μην αποκτά πρόσβαση σε λειτουργικές ρυθμίσεις μέσω
 * του `ConfigService<EnvConfig, true>`. Το πραγματικό αντικείμενο που
 * επιστρέφει το `validateEnv` **έχει επιπλέον** τα raw strings των
 * λειτουργικών (βλ. `validateEnv` πιο κάτω) — αυτό αφορά μόνο τη μεταφορά
 * τους μέσω `process.env`, όχι το typed API.
 */
export type EnvConfig = BootstrapEnv;

/**
 * Ό,τι επιστρέφει πραγματικά το `validateEnv` (T34): οι bootstrap,
 * τυποποιημένες, **και** όποιες λειτουργικές μεταβλητές υπήρχαν στο input,
 * ως raw strings. Ξεχωριστός τύπος από το `EnvConfig` που βλέπει το
 * `AppConfigService` — αυτό δεν είναι το typed API κανενός service, είναι
 * απλώς το σχήμα του αντικειμένου που περνά στο `process.env`
 * (`assignVariablesToProcess`).
 *
 * Το index signature είναι `unknown`, όχι `string`: τα bootstrap πεδία του
 * `EnvConfig` έχουν ήδη δικό τους, ακριβή τύπο (`number`, `boolean`, …) και
 * πρέπει να συνυπάρχουν με τα raw strings των λειτουργικών χωρίς σύγκρουση.
 */
export type ValidatedEnv = EnvConfig & Record<string, unknown>;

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
 * Επιλέγει από το (ήδη καθαρισμένο) input μόνο ό,τι αντιστοιχεί σε
 * λειτουργική ρύθμιση (`ENV_TO_SETTING`, T26), **αυτούσιο** — καμία
 * επικύρωση, καμία μετατροπή τύπου. Λείπουσα μεταβλητή δεν εμφανίζεται καν
 * ως κλειδί (T34): ένα `undefined` ή κενό string θα σκέπαζε το default που
 * υπολογίζει ο `SettingsService`.
 */
function operationalRawFromEnv(
  cleaned: Record<string, string | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const envName of Object.keys(ENV_TO_SETTING)) {
    const value = cleaned[envName];
    if (value === undefined) continue;
    result[envName] = value;
  }
  return result;
}

/**
 * Validate-on-boot entrypoint — περνιέται ως `validate` στο
 * `ConfigModule.forRoot()`. Το `@nestjs/config` αναθέτει στο `process.env`
 * **μόνο** ό,τι επιστρέφει αυτή η συνάρτηση (`assignVariablesToProcess`) — γι'
 * αυτό ο ρόλος της είναι διπλός (T34):
 *
 * 1. **Επικυρώνει** τις bootstrap μεταβλητές. Αν σκάσει, το Nest crash-άρει
 *    στο bootstrap. Το μήνυμα σφάλματος απαριθμεί ΟΛΑ τα λάθη ταυτόχρονα,
 *    όχι μόνο το πρώτο.
 * 2. **Προωθεί** τις λειτουργικές μεταβλητές αυτούσιες (raw strings, χωρίς
 *    zod) — δεν τις επικυρώνει, μόνο τις μεταφέρει. Χωρίς αυτό, μια τιμή που
 *    ζει σε αρχείο `.env` (δηλαδή κάθε τοπικό περιβάλλον) δεν φτάνει ποτέ στο
 *    `process.env`, άρα ούτε στον `SettingsService.readEnv()` — μόνο οι
 *    πραγματικές μεταβλητές περιβάλλοντος (Docker/K8s, `export`) θα δούλευαν.
 *
 * Οι λειτουργικές ρυθμίσεις **δεν** επικυρώνονται εδώ, σκόπιμα:
 *
 * - **D18**: άκυρη λειτουργική τιμή πρέπει να δίνει warn + default, όχι να
 *   ρίχνει το boot. Αυτό το κάνει ήδη σωστά ο `SettingsService.readEnv()` —
 *   δύο σημεία επικύρωσης θα σήμαιναν δύο διαφορετικές συμπεριφορές για το
 *   ίδιο λάθος.
 * - **Μία πηγή αλήθειας**: το `settings.schema.ts` είναι ο ορισμός των
 *   λειτουργικών (T26)· το `env.schema.ts` δεν ξαναδηλώνει τους κανόνες τους.
 *
 * Και δεν **απαιτούνται** πια στο boot (D18): η εφαρμογή σηκώνεται αρύθμιστη,
 * το `/health/ready` απαντά 503 με τη λίστα των ελλείψεων και ο
 * `ReadinessService` κρατά poller και worker σε παύση μέχρι να συμπληρωθούν.
 * Ένα deployment χωρίς folder id δεν πρέπει να εμποδίζει την ίδια την
 * εφαρμογή που θα το όριζε να σηκωθεί.
 *
 * Ο διαχωρισμός του D17 παραμένει άθικτος σε επίπεδο **API**: το
 * `AppConfigService` δεν αποκτά νέους getters — το `process.env` είναι απλώς
 * ο δίαυλος μεταφοράς.
 */
export function validateEnv(
  raw: Record<string, string | undefined>,
): ValidatedEnv {
  const cleaned = blankToUndefined(raw);
  const bootstrap = envSchema.safeParse(cleaned);

  if (!bootstrap.success) {
    const problems: EnvProblem[] = bootstrap.error.issues.map((issue) => ({
      path: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    throw new Error(formatProblems(problems));
  }

  const operationalRaw = operationalRawFromEnv(cleaned);

  return { ...bootstrap.data, ...operationalRaw };
}
