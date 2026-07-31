import { envSchema, validateEnv } from './env.schema';
import { ENV_TO_SETTING } from './settings.schema';

/**
 * Πλήρες, έγκυρο env — όλες οι μεταβλητές του .env.example.
 *
 * Το `envSchema` κρατά **μόνο** τις bootstrap μεταβλητές (D17)· τις
 * λειτουργικές τις επικυρώνει το `settings.schema.ts` και τις σερβίρει ο
 * `SettingsService`. Το `validateEnv` έχει διπλό ρόλο (T34): επικυρώνει τις
 * bootstrap **και** προωθεί τις λειτουργικές αυτούσιες (raw strings, χωρίς
 * zod) ώστε να φτάσουν στο `process.env` — αλλιώς μια τιμή που ζει μόνο σε
 * αρχείο `.env` δεν φτάνει ποτέ στον `SettingsService`, γιατί το
 * `@nestjs/config` αναθέτει στο `process.env` μόνο ό,τι επιστρέφει η
 * `validate`. Ο διαχωρισμός του D17 παραμένει σε επίπεδο API: το
 * `AppConfigService` δεν αποκτά νέους getters.
 */
function validEnv(): Record<string, string> {
  return {
    NODE_ENV: 'development',
    PORT: '3000',
    LOG_LEVEL: 'info',

    MONGO_URI: 'mongodb://localhost:27017/zoho-triage',

    REDIS_HOST: 'localhost',
    REDIS_PORT: '6380',
    REDIS_PASSWORD: '',
    REDIS_TLS: 'false',

    ZOHO_ACCOUNTS_BASE_URL: 'https://accounts.zoho.com',
    ZOHO_MAIL_BASE_URL: 'https://mail.zoho.com',
    ZOHO_DESK_BASE_URL: 'https://desk.zoho.com',

    ZOHO_CLIENT_ID: 'client-id-value',
    ZOHO_CLIENT_SECRET: 'client-secret-value',
    ZOHO_MAIL_REFRESH_TOKEN: 'mail-refresh-token',
    ZOHO_DESK_REFRESH_TOKEN: 'desk-refresh-token',

    ZOHO_MAIL_ACCOUNT_ID: 'mail-account-id',
    ZOHO_MAIL_INBOX_FOLDER_ID: 'inbox-folder-id',
    ZOHO_MAIL_REVIEW_DISPOSITION: 'move',
    ZOHO_MAIL_REVIEW_FOLDER_ID: 'review-folder-id',
    ZOHO_MAIL_REVIEW_LABEL_ID: 'review-label-id',
    ZOHO_MAIL_TICKETED_DISPOSITION: 'move',
    ZOHO_MAIL_TICKETED_FOLDER_ID: 'ticketed-folder-id',
    ZOHO_MAIL_TICKETED_LABEL_ID: 'ticketed-label-id',
    ZOHO_MAIL_SKIPPED_DISPOSITION: 'move',
    ZOHO_MAIL_SKIPPED_FOLDER_ID: 'skipped-folder-id',
    ZOHO_MAIL_SKIPPED_LABEL_ID: 'skipped-label-id',
    ZOHO_MAIL_SKIPPED_RULES:
      '[{"key":"ads","label":"Διαφημιστικά","description":"Newsletters χωρίς αίτημα υποστήριξης.","disposition":"both","folderId":"F-ads","labelId":"LBL-ads","markAsRead":true}]',

    ZOHO_VERIFY_FOLDERS_ON_BOOT: 'true',

    ZOHO_DESK_ORG_ID: 'desk-org-id',
    ZOHO_DESK_DEFAULT_DEPARTMENT_ID: 'default-department-id',
    ZOHO_DESK_DEPARTMENTS:
      '[{"key":"sales","label":"Πωλήσεις","description":"Τιμές και παραγγελίες.","zohoDepartmentId":"DEP-1"}]',
    ZOHO_DESK_PRIORITIES:
      '[{"key":"urgent","label":"Επείγον","description":"Πλήρης διακοπή υπηρεσίας.","zohoPriority":"High"}]',

    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),

    OPENROUTER_API_KEY: 'sk-or-key',
    OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
    OPENROUTER_MODEL: 'anthropic/claude-3.5-sonnet',
    OPENROUTER_APP_URL: 'https://example.com',
    OPENROUTER_APP_TITLE: 'zoho-triage',
    OPENROUTER_TIMEOUT_MS: '30000',
    OPENROUTER_MAX_RETRIES: '2',
    OPENROUTER_VERIFY_MODEL_ON_BOOT: 'true',
    OPENROUTER_ENABLE_PROMPT_CACHE: 'false',
    OPENROUTER_TEMPERATURE: '0',

    LLM_SUPPORT_CONFIDENCE_THRESHOLD: '0.75',
    LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD: '0.85',
    LLM_DEPARTMENT_CONFIDENCE_THRESHOLD: '0.7',
    LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD: '0.7',
    LLM_CIRCUIT_BREAKER_FAILURES: '5',
    LLM_CIRCUIT_BREAKER_COOLDOWN_MS: '600000',

    SHADOW_MODE: 'true',
    DESK_WRITES_ENABLED: 'true',
    POLLER_ENABLED: 'true',
    POLL_INTERVAL_SECONDS: '90',
    POLL_PAGE_SIZE: '50',
    POLL_MAX_PAGES: '20',
    POLL_OVERLAP_MINUTES: '10',
    CLAIM_REAPER_STALE_MINUTES: '15',
    CLAIM_REAPER_MAX_ATTEMPTS: '5',
    QUEUE_CONCURRENCY: '3',
    MAX_CONTENT_CHARS: '6000',

    BLOCKED_DOMAINS: 'blocked-a.com,Blocked-B.com',
    DROP_SENDERS: 'noreply@,no-reply@,mailer-daemon@,postmaster@,bounce@',

    ADMIN_BEARER_TOKEN: 'a'.repeat(24),
    METRICS_REQUIRE_AUTH: 'true',
  };
}

describe('envSchema', () => {
  it('κρατά μόνο τις bootstrap μεταβλητές του D17', () => {
    expect(Object.keys(envSchema.shape).sort()).toEqual(
      [
        'NODE_ENV',
        'PORT',
        'LOG_LEVEL',
        'MONGO_URI',
        'REDIS_HOST',
        'REDIS_PORT',
        'REDIS_PASSWORD',
        'REDIS_TLS',
        'TOKEN_ENCRYPTION_KEY',
        'ZOHO_CLIENT_ID',
        'ZOHO_CLIENT_SECRET',
        'ZOHO_MAIL_REFRESH_TOKEN',
        'ZOHO_DESK_REFRESH_TOKEN',
        'OPENROUTER_API_KEY',
        'ADMIN_BEARER_TOKEN',
        'ZOHO_ACCOUNTS_BASE_URL',
        'ZOHO_MAIL_BASE_URL',
        'ZOHO_DESK_BASE_URL',
        'OPENROUTER_BASE_URL',
        'ZOHO_HTTP_TIMEOUT_MS',
        'OPENROUTER_TIMEOUT_MS',
        'OPENROUTER_MAX_RETRIES',
        'QUEUE_CONCURRENCY',
      ].sort(),
    );
  });
});

describe('validateEnv', () => {
  it('περνάει με έγκυρο env και μετατρέπει τους σωστούς τύπους', () => {
    const config = validateEnv(validEnv());

    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3000);
    expect(typeof config.PORT).toBe('number');

    expect(config.REDIS_TLS).toBe(false);
    expect(config.QUEUE_CONCURRENCY).toBe(3);
    expect(config.OPENROUTER_MAX_RETRIES).toBe(2);

    expect(config.TOKEN_ENCRYPTION_KEY).toBe('a'.repeat(64));
  });

  /**
   * T34: ο διαχωρισμός του D17 είναι σε επίπεδο **API**, όχι `process.env`.
   * Το `validateEnv` προωθεί τις λειτουργικές αυτούσιες — ως raw strings,
   * χωρίς zod — ώστε να φτάσουν στο `process.env` και από εκεί στον
   * `SettingsService`. Χωρίς αυτό, μια τιμή που ζει μόνο σε αρχείο `.env`
   * (δηλαδή κάθε τοπικό περιβάλλον) δεν φτάνει ποτέ εκεί.
   */
  it('προωθεί τις λειτουργικές μεταβλητές αυτούσιες, μαζί με τις επικυρωμένες bootstrap', () => {
    const config = validateEnv(validEnv());

    for (const key of Object.keys(envSchema.shape)) {
      expect(config).toHaveProperty(key);
    }

    // Raw strings — δεν τις επικυρώνει ούτε τις τυποποιεί το validateEnv,
    // αυτό είναι δουλειά του settings.schema.ts / SettingsService.
    expect(config.SHADOW_MODE).toBe('true');
    expect(config.OPENROUTER_MODEL).toBe('anthropic/claude-3.5-sonnet');
    expect(config.BLOCKED_DOMAINS).toBe('blocked-a.com,Blocked-B.com');
    expect(typeof config.POLL_PAGE_SIZE).toBe('string');
    expect(config.POLL_PAGE_SIZE).toBe('50');
  });

  it('προωθεί κάθε λειτουργική μεταβλητή που υπάρχει στο input — καμία δεν χάνεται', () => {
    const env = validEnv();
    const config = validateEnv(env);

    for (const envName of Object.keys(ENV_TO_SETTING)) {
      expect(config).toHaveProperty(envName, env[envName]);
    }
  });

  it('δεν εμφανίζει στο αποτέλεσμα λειτουργική μεταβλητή που λείπει από το input', () => {
    const env = validEnv();
    delete env.SHADOW_MODE;
    delete env.OPENROUTER_MODEL;

    const config = validateEnv(env);

    // Ούτε undefined ιδιότητα ούτε κενό string — αλλιώς θα σκέπαζε το
    // default του SettingsService.
    expect('SHADOW_MODE' in config).toBe(false);
    expect('OPENROUTER_MODEL' in config).toBe(false);
  });

  /**
   * T34/D18: το CLAIM_REAPER_MAX_ATTEMPTS είναι λειτουργική ρύθμιση — άκυρη
   * τιμή δεν σκάει πια το boot, περνά αυτούσια στον SettingsService που κάνει
   * warn + default.
   */
  it('δεν σκάει πια για μη θετικό CLAIM_REAPER_MAX_ATTEMPTS — περνά αυτούσιο', () => {
    const config = validateEnv({
      ...validEnv(),
      CLAIM_REAPER_MAX_ATTEMPTS: '0',
    });

    expect(config.CLAIM_REAPER_MAX_ATTEMPTS).toBe('0');
  });

  it('δίνει default στο ZOHO_HTTP_TIMEOUT_MS και απορρίπτει μη αριθμό', () => {
    expect(validateEnv(validEnv()).ZOHO_HTTP_TIMEOUT_MS).toBe(15000);
    expect(() =>
      validateEnv({ ...validEnv(), ZOHO_HTTP_TIMEOUT_MS: 'αργά' }),
    ).toThrow(/ZOHO_HTTP_TIMEOUT_MS/);
  });

  it('απορρίπτει LOG_LEVEL που δεν είναι έγκυρο pino level', () => {
    expect(() => validateEnv({ ...validEnv(), LOG_LEVEL: 'verbose' })).toThrow(
      /LOG_LEVEL/,
    );
  });

  it('δέχεται κάθε έγκυρο pino level', () => {
    for (const level of [
      'trace',
      'debug',
      'info',
      'warn',
      'error',
      'fatal',
      'silent',
    ]) {
      expect(validateEnv({ ...validEnv(), LOG_LEVEL: level }).LOG_LEVEL).toBe(
        level,
      );
    }
  });

  /**
   * Μόνο τα bootstrap defaults ελέγχονται εδώ. Τα defaults των λειτουργικών
   * ρυθμίσεων (`OPENROUTER_APP_TITLE`, `BLOCKED_DOMAINS`, `SHADOW_MODE`, …)
   * ανήκουν στο `settings.schema.spec.ts` — μία πηγή αλήθειας, ένας έλεγχος.
   */
  it('εφαρμόζει τα σωστά defaults όταν παραλείπονται προαιρετικές μεταβλητές', () => {
    const env = validEnv();
    delete env.PORT;
    delete env.REDIS_PASSWORD;
    delete env.OPENROUTER_APP_URL;
    delete env.OPENROUTER_APP_TITLE;
    delete env.BLOCKED_DOMAINS;
    delete env.SHADOW_MODE;

    const config = validateEnv(env);

    expect(config.PORT).toBe(3000);
    expect(config.REDIS_PASSWORD).toBe('');
    expect(config.QUEUE_CONCURRENCY).toBe(3);
  });

  it('δέχεται env χωρίς POLLER_ENABLED — η ρύθμιση έχει default και δεν είναι υποχρεωτική', () => {
    const env = validEnv();
    delete env.POLLER_ENABLED;

    expect(() => validateEnv(env)).not.toThrow();
  });

  it('δεν σκάει πια για POLLER_ENABLED που δεν είναι true/false — περνά αυτούσιο', () => {
    const env = validEnv();
    env.POLLER_ENABLED = 'ναι';

    const config = validateEnv(env);

    expect(config.POLLER_ENABLED).toBe('ναι');
  });

  it('σκάει όταν λείπει υποχρεωτική μεταβλητή χωρίς default (π.χ. ZOHO_CLIENT_ID)', () => {
    const env = validEnv();
    delete env.ZOHO_CLIENT_ID;

    expect(() => validateEnv(env)).toThrow(/ZOHO_CLIENT_ID/);
  });

  /**
   * D18: οι **λειτουργικές** ρυθμίσεις δεν απαιτούνται πια στο boot. Μέχρι το
   * T28 το `validateEnv` τις απαιτούσε, οπότε ένα deployment χωρίς folder id
   * δεν σηκωνόταν καθόλου — δηλαδή δεν σηκωνόταν ούτε το API που θα το
   * όριζε. Η έλλειψη φαίνεται τώρα στο `/health/ready` και κρατά τον poller
   * και τον worker σε παύση, χωρίς να ρίχνει τη διεργασία.
   */
  it('δεν σκάει όταν λείπει λειτουργική ρύθμιση — η εφαρμογή σηκώνεται αρύθμιστη', () => {
    const env = validEnv();
    delete env.ZOHO_MAIL_SKIPPED_FOLDER_ID;
    delete env.ZOHO_MAIL_ACCOUNT_ID;
    delete env.OPENROUTER_MODEL;

    expect(() => validateEnv(env)).not.toThrow();
  });

  it('εξακολουθεί να σκάει για **bootstrap** μεταβλητή που λείπει', () => {
    const env = validEnv();
    delete env.MONGO_URI;

    expect(() => validateEnv(env)).toThrow(/MONGO_URI/);
  });

  it('σκάει όταν το TOKEN_ENCRYPTION_KEY δεν είναι hex 64 χαρακτήρων', () => {
    const env = validEnv();
    env.TOKEN_ENCRYPTION_KEY = 'not-hex-and-too-short';

    expect(() => validateEnv(env)).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('σκάει όταν το TOKEN_ENCRYPTION_KEY έχει σωστό μήκος αλλά μη-hex χαρακτήρες', () => {
    const env = validEnv();
    env.TOKEN_ENCRYPTION_KEY = 'z'.repeat(64);

    expect(() => validateEnv(env)).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('δεν σκάει πια όταν το LLM confidence threshold είναι εκτός 0–1 — περνά αυτούσιο', () => {
    const env = validEnv();
    env.LLM_SUPPORT_CONFIDENCE_THRESHOLD = '1.5';

    const config = validateEnv(env);

    expect(config.LLM_SUPPORT_CONFIDENCE_THRESHOLD).toBe('1.5');
  });

  it('δεν σκάει πια όταν το LLM confidence threshold είναι αρνητικό — περνά αυτούσιο', () => {
    const env = validEnv();
    env.LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD = '-0.1';

    const config = validateEnv(env);

    expect(config.LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD).toBe('-0.1');
  });

  /**
   * D18/T34: άκυρη τιμή λειτουργικής μεταβλητής δεν είναι πια λόγος να σκάσει
   * το boot — το `validateEnv` προωθεί την τιμή αυτούσια και είναι ο
   * `SettingsService` που κάνει warn + πέφτει στο default
   * (`settings.service.spec.ts`). Η κάλυψη του crash μετακινείται εκεί, δεν
   * χάνεται.
   */
  it('δεν σκάει πια όταν ένα boolean flag λειτουργικής ρύθμισης έχει άκυρη τιμή — περνά αυτούσιο', () => {
    const env = validEnv();
    env.SHADOW_MODE = 'yes';

    const config = validateEnv(env);

    expect(config.SHADOW_MODE).toBe('yes');
  });

  it('σκάει όταν ένα *_BASE_URL δεν είναι έγκυρο URL', () => {
    const env = validEnv();
    env.OPENROUTER_BASE_URL = 'not-a-url';

    expect(() => validateEnv(env)).toThrow(/OPENROUTER_BASE_URL/);
  });

  it('σκάει όταν το ADMIN_BEARER_TOKEN έχει λιγότερους από 16 χαρακτήρες', () => {
    const env = validEnv();
    env.ADMIN_BEARER_TOKEN = 'short';

    expect(() => validateEnv(env)).toThrow(/ADMIN_BEARER_TOKEN/);
  });

  it('σκάει όταν λείπει αριθμητική μεταβλητή τύπου (π.χ. PORT μη αριθμός)', () => {
    const env = validEnv();
    env.PORT = 'not-a-number';

    expect(() => validateEnv(env)).toThrow(/PORT/);
  });

  /**
   * Μόνο bootstrap λάθη εδώ (T34): οι λειτουργικές δεν επικυρώνονται πια από
   * το `validateEnv`, οπότε δεν μπορούν να εμφανιστούν σε αυτό το μήνυμα.
   */
  it('το μήνυμα σφάλματος απαριθμεί πολλαπλά ταυτόχρονα λάθη, όχι μόνο το πρώτο', () => {
    const env = validEnv();
    delete env.ZOHO_CLIENT_ID;
    delete env.OPENROUTER_API_KEY;
    env.TOKEN_ENCRYPTION_KEY = 'too-short';
    env.LOG_LEVEL = 'verbose';

    let message = '';
    try {
      validateEnv(env);
      throw new Error('έπρεπε να είχε σκάσει');
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/ZOHO_CLIENT_ID/);
    expect(message).toMatch(/OPENROUTER_API_KEY/);
    expect(message).toMatch(/TOKEN_ENCRYPTION_KEY/);
    expect(message).toMatch(/LOG_LEVEL/);
  });
});
