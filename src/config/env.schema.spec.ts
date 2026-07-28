import { envSchema, validateEnv } from './env.schema';

/**
 * Πλήρες, έγκυρο env — όλες οι μεταβλητές του .env.example.
 *
 * Από το T26 το `envSchema` κρατά **μόνο** τις bootstrap μεταβλητές (D17)·
 * τις λειτουργικές τις επικυρώνει το `settings.schema.ts`. Το `validateEnv`
 * τις ενώνει, ώστε το `AppConfigService` να μείνει αμετάβλητο μέχρι το T28.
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
    ZOHO_MAIL_REVIEW_FOLDER_ID: 'review-folder-id',
    ZOHO_MAIL_TICKETED_FOLDER_ID: 'ticketed-folder-id',
    ZOHO_MAIL_SKIPPED_FOLDER_ID: 'skipped-folder-id',

    ZOHO_DESK_ORG_ID: 'desk-org-id',
    ZOHO_DESK_DEFAULT_DEPARTMENT_ID: 'default-department-id',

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

    LLM_SUPPORT_CONFIDENCE_THRESHOLD: '0.75',
    LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD: '0.85',
    LLM_CIRCUIT_BREAKER_FAILURES: '5',
    LLM_CIRCUIT_BREAKER_COOLDOWN_MS: '600000',

    SHADOW_MODE: 'true',
    POLL_INTERVAL_SECONDS: '90',
    POLL_PAGE_SIZE: '50',
    POLL_MAX_PAGES: '20',
    POLL_OVERLAP_MINUTES: '10',
    CLAIM_REAPER_STALE_MINUTES: '15',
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
    expect(config.SHADOW_MODE).toBe(true);
    expect(config.OPENROUTER_VERIFY_MODEL_ON_BOOT).toBe(true);
    expect(config.OPENROUTER_ENABLE_PROMPT_CACHE).toBe(false);
    expect(config.METRICS_REQUIRE_AUTH).toBe(true);

    expect(config.LLM_SUPPORT_CONFIDENCE_THRESHOLD).toBe(0.75);
    expect(config.LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD).toBe(0.85);

    expect(config.BLOCKED_DOMAINS).toEqual(['blocked-a.com', 'blocked-b.com']);
    expect(config.DROP_SENDERS).toEqual([
      'noreply@',
      'no-reply@',
      'mailer-daemon@',
      'postmaster@',
      'bounce@',
    ]);

    expect(config.TOKEN_ENCRYPTION_KEY).toBe('a'.repeat(64));
  });

  it('δίνει default 5 στο CLAIM_REAPER_MAX_ATTEMPTS και απορρίπτει μη θετικό', () => {
    expect(validateEnv(validEnv()).CLAIM_REAPER_MAX_ATTEMPTS).toBe(5);
    expect(
      validateEnv({ ...validEnv(), CLAIM_REAPER_MAX_ATTEMPTS: '3' })
        .CLAIM_REAPER_MAX_ATTEMPTS,
    ).toBe(3);
    expect(() =>
      validateEnv({ ...validEnv(), CLAIM_REAPER_MAX_ATTEMPTS: '0' }),
    ).toThrow(/CLAIM_REAPER_MAX_ATTEMPTS/);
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

  it('εφαρμόζει τα σωστά defaults όταν παραλείπονται προαιρετικές μεταβλητές', () => {
    const env = validEnv();
    delete env.PORT;
    delete env.OPENROUTER_APP_URL;
    delete env.OPENROUTER_APP_TITLE;
    delete env.BLOCKED_DOMAINS;
    delete env.REDIS_PASSWORD;
    delete env.SHADOW_MODE;

    const config = validateEnv(env);

    expect(config.PORT).toBe(3000);
    expect(config.OPENROUTER_APP_URL).toBeUndefined();
    expect(config.OPENROUTER_APP_TITLE).toBe('zoho-triage');
    expect(config.BLOCKED_DOMAINS).toEqual([]);
    expect(config.REDIS_PASSWORD).toBe('');
    expect(config.SHADOW_MODE).toBe(true);
  });

  it('ενεργοποιεί τον poller όταν λείπει το POLLER_ENABLED', () => {
    const env = validEnv();
    delete env.POLLER_ENABLED;

    expect(validateEnv(env).POLLER_ENABLED).toBe(true);
  });

  it('επιτρέπει να απενεργοποιηθεί ο poller ρητά', () => {
    const env = validEnv();
    env.POLLER_ENABLED = 'false';

    expect(validateEnv(env).POLLER_ENABLED).toBe(false);
  });

  it('σκάει όταν λείπει υποχρεωτική μεταβλητή χωρίς default (π.χ. ZOHO_CLIENT_ID)', () => {
    const env = validEnv();
    delete env.ZOHO_CLIENT_ID;

    expect(() => validateEnv(env)).toThrow(/ZOHO_CLIENT_ID/);
  });

  it('σκάει όταν λείπει το ZOHO_MAIL_SKIPPED_FOLDER_ID', () => {
    const env = validEnv();
    delete env.ZOHO_MAIL_SKIPPED_FOLDER_ID;

    expect(() => validateEnv(env)).toThrow(/ZOHO_MAIL_SKIPPED_FOLDER_ID/);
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

  it('σκάει όταν το LLM confidence threshold είναι εκτός 0–1', () => {
    const env = validEnv();
    env.LLM_SUPPORT_CONFIDENCE_THRESHOLD = '1.5';

    expect(() => validateEnv(env)).toThrow(/LLM_SUPPORT_CONFIDENCE_THRESHOLD/);
  });

  it('σκάει όταν το LLM confidence threshold είναι αρνητικό', () => {
    const env = validEnv();
    env.LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD = '-0.1';

    expect(() => validateEnv(env)).toThrow(
      /LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD/,
    );
  });

  it('σκάει όταν ένα boolean flag έχει τιμή διαφορετική από true/false', () => {
    const env = validEnv();
    env.SHADOW_MODE = 'yes';

    expect(() => validateEnv(env)).toThrow(/SHADOW_MODE/);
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

  it('το μήνυμα σφάλματος απαριθμεί πολλαπλά ταυτόχρονα λάθη, όχι μόνο το πρώτο', () => {
    const env = validEnv();
    delete env.ZOHO_CLIENT_ID;
    delete env.OPENROUTER_API_KEY;
    env.TOKEN_ENCRYPTION_KEY = 'too-short';
    env.LLM_SUPPORT_CONFIDENCE_THRESHOLD = '2';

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
    expect(message).toMatch(/LLM_SUPPORT_CONFIDENCE_THRESHOLD/);
  });
});
