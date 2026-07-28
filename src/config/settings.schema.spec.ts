import { envSchema } from './env.schema';
import {
  ENV_TO_SETTING,
  REQUIRED_SETTINGS,
  SETTINGS_DEFAULTS,
  SETTINGS_DEFINITION,
  SETTINGS_FORM_SCHEMA,
  SETTING_KEYS,
  readSettingsFromEnv,
  settingsSchema,
} from './settings.schema';

/** Πλήρες, έγκυρο σετ λειτουργικών ρυθμίσεων — η βάση κάθε test. */
function validSettings(): Record<string, unknown> {
  return {
    zohoMailAccountId: 'mail-account-id',
    zohoMailInboxFolderId: 'inbox-folder-id',
    zohoMailReviewFolderId: 'review-folder-id',
    zohoMailTicketedFolderId: 'ticketed-folder-id',
    zohoMailSkippedFolderId: 'skipped-folder-id',
    zohoDeskOrgId: 'desk-org-id',
    zohoDeskDefaultDepartmentId: 'default-department-id',
    openRouterModel: 'anthropic/claude-3.5-sonnet',
  };
}

function messagesFor(input: Record<string, unknown>, key: string): string[] {
  const result = settingsSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues
    .filter((issue) => issue.path[0] === key)
    .map((issue) => issue.message);
}

describe('settingsSchema', () => {
  it('δέχεται πλήρες σετ και συμπληρώνει τα defaults', () => {
    const result = settingsSchema.parse(validSettings());

    expect(result.pollPageSize).toBe(50);
    expect(result.pollIntervalSeconds).toBe(90);
    expect(result.shadowMode).toBe(true);
    expect(result.pollerEnabled).toBe(true);
    expect(result.llmSupportConfidenceThreshold).toBe(0.75);
    expect(result.llmNotSupportConfidenceThreshold).toBe(0.85);
    expect(result.openRouterAppTitle).toBe('zoho-triage');
    expect(result.openRouterAppUrl).toBeUndefined();
    expect(result.blockedDomains).toEqual([]);
    expect(result.dropSenders).toEqual([
      'noreply@',
      'no-reply@',
      'mailer-daemon@',
      'postmaster@',
      'bounce@',
    ]);
  });

  it('απορρίπτει με ελληνικό μήνυμα όταν λείπει υποχρεωτική ρύθμιση', () => {
    const input = validSettings();
    delete input.zohoMailInboxFolderId;

    expect(messagesFor(input, 'zohoMailInboxFolderId')).toEqual([
      'είναι υποχρεωτικό πεδίο',
    ]);
  });

  it('απορρίπτει με ελληνικό μήνυμα κενή υποχρεωτική ρύθμιση', () => {
    const input = { ...validSettings(), zohoDeskOrgId: '' };

    expect(messagesFor(input, 'zohoDeskOrgId')).toEqual([
      'είναι υποχρεωτικό πεδίο',
    ]);
  });

  it('απορρίπτει threshold εκτός του 0–1 με ελληνικό μήνυμα', () => {
    expect(
      messagesFor(
        { ...validSettings(), llmSupportConfidenceThreshold: 1.5 },
        'llmSupportConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);

    expect(
      messagesFor(
        { ...validSettings(), llmNotSupportConfidenceThreshold: -0.1 },
        'llmNotSupportConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);
  });

  it('απορρίπτει αρνητικό pollPageSize με ελληνικό μήνυμα', () => {
    expect(
      messagesFor({ ...validSettings(), pollPageSize: -5 }, 'pollPageSize'),
    ).toEqual(['πρέπει να είναι θετικός αριθμός']);
  });

  it('απορρίπτει μη ακέραιο pollPageSize', () => {
    expect(
      messagesFor({ ...validSettings(), pollPageSize: 12.5 }, 'pollPageSize'),
    ).toEqual(['πρέπει να είναι ακέραιος']);
  });

  it('δέχεται μηδέν στο pollOverlapMinutes αλλά όχι αρνητικό', () => {
    expect(
      settingsSchema.parse({ ...validSettings(), pollOverlapMinutes: 0 })
        .pollOverlapMinutes,
    ).toBe(0);
    expect(
      messagesFor(
        { ...validSettings(), pollOverlapMinutes: -1 },
        'pollOverlapMinutes',
      ),
    ).toEqual(['δεν μπορεί να είναι αρνητικός']);
  });

  it('απορρίπτει άκυρο openRouterAppUrl με ελληνικό μήνυμα', () => {
    expect(
      messagesFor(
        { ...validSettings(), openRouterAppUrl: 'not-a-url' },
        'openRouterAppUrl',
      ),
    ).toEqual(['πρέπει να είναι έγκυρο URL']);
  });

  it('απορρίπτει μη-boolean σε boolean ρύθμιση με ελληνικό μήνυμα', () => {
    expect(
      messagesFor({ ...validSettings(), shadowMode: 'yes' }, 'shadowMode'),
    ).toEqual(['πρέπει να είναι true ή false']);
  });

  it('δέχεται λίστες ως string[] και τις κανονικοποιεί', () => {
    const result = settingsSchema.parse({
      ...validSettings(),
      blockedDomains: [' Blocked-A.com ', '', 'BLOCKED-b.com'],
    });

    expect(result.blockedDomains).toEqual(['blocked-a.com', 'blocked-b.com']);
  });

  it('απορρίπτει comma-separated string σε λίστα — το API στέλνει array', () => {
    expect(
      messagesFor(
        { ...validSettings(), dropSenders: 'noreply@,bounce@' },
        'dropSenders',
      ),
    ).toEqual(['πρέπει να είναι λίστα από κείμενα']);
  });

  it('απαριθμεί όλα τα λάθη μαζί, όχι μόνο το πρώτο', () => {
    const input = validSettings();
    delete input.openRouterModel;
    const result = settingsSchema.safeParse({
      ...input,
      pollPageSize: 0,
      llmSupportConfidenceThreshold: 2,
    });

    expect(result.success).toBe(false);
    const paths = result.success
      ? []
      : result.error.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining([
        'openRouterModel',
        'pollPageSize',
        'llmSupportConfidenceThreshold',
      ]),
    );
  });
});

describe('SETTINGS_DEFINITION — παράγωγα', () => {
  it('καλύπτει τις λειτουργικές ρυθμίσεις του D17', () => {
    expect(SETTING_KEYS).toEqual(
      expect.arrayContaining([
        'zohoMailAccountId',
        'zohoVerifyFoldersOnBoot',
        'zohoDeskOrgId',
        'openRouterModel',
        'openRouterVerifyModelOnBoot',
        'openRouterEnablePromptCache',
        'llmCircuitBreakerFailures',
        'llmCircuitBreakerCooldownMs',
        'shadowMode',
        'pollerEnabled',
        'pollMaxPages',
        'claimReaperStaleMinutes',
        'claimReaperMaxAttempts',
        'maxContentChars',
        'blockedDomains',
        'dropSenders',
        'metricsRequireAuth',
      ]),
    );
  });

  it('το ENV_TO_SETTING καλύπτει κάθε κλειδί του SETTINGS_DEFINITION', () => {
    const mapped = Object.values(ENV_TO_SETTING).sort();

    expect(mapped).toEqual([...SETTING_KEYS].sort());
    for (const key of SETTING_KEYS) {
      expect(ENV_TO_SETTING[SETTINGS_DEFINITION[key].env]).toBe(key);
    }
  });

  it('καμία ρύθμιση δεν ορίζεται και στο envSchema — ο διαχωρισμός του D17', () => {
    const bootstrapKeys = Object.keys(envSchema.shape);
    const overlap = Object.keys(ENV_TO_SETTING).filter((envName) =>
      bootstrapKeys.includes(envName),
    );

    expect(overlap).toEqual([]);
  });

  it('τα REQUIRED_SETTINGS είναι ακριβώς οι ρυθμίσεις χωρίς λογικό default', () => {
    expect([...REQUIRED_SETTINGS].sort()).toEqual(
      [
        'openRouterModel',
        'zohoDeskDefaultDepartmentId',
        'zohoDeskOrgId',
        'zohoMailAccountId',
        'zohoMailInboxFolderId',
        'zohoMailReviewFolderId',
        'zohoMailSkippedFolderId',
        'zohoMailTicketedFolderId',
      ].sort(),
    );
  });

  it('καμία required ρύθμιση δεν έχει default, και κάθε άλλη έχει', () => {
    for (const key of SETTING_KEYS) {
      const isRequired = REQUIRED_SETTINGS.includes(key);
      const hasDefault = key in SETTINGS_DEFAULTS;

      if (isRequired) {
        expect(hasDefault).toBe(false);
      } else if (key !== 'openRouterAppUrl') {
        expect(hasDefault).toBe(true);
      }
    }
  });

  it('τα SETTINGS_DEFAULTS κρατούν τις τιμές που είχε το .env', () => {
    expect(SETTINGS_DEFAULTS.pollIntervalSeconds).toBe(90);
    expect(SETTINGS_DEFAULTS.pollPageSize).toBe(50);
    expect(SETTINGS_DEFAULTS.pollMaxPages).toBe(20);
    expect(SETTINGS_DEFAULTS.pollOverlapMinutes).toBe(10);
    expect(SETTINGS_DEFAULTS.claimReaperStaleMinutes).toBe(15);
    expect(SETTINGS_DEFAULTS.claimReaperMaxAttempts).toBe(5);
    expect(SETTINGS_DEFAULTS.maxContentChars).toBe(6000);
    expect(SETTINGS_DEFAULTS.llmCircuitBreakerFailures).toBe(5);
    expect(SETTINGS_DEFAULTS.llmCircuitBreakerCooldownMs).toBe(600000);
    expect(SETTINGS_DEFAULTS.shadowMode).toBe(true);
    expect(SETTINGS_DEFAULTS.pollerEnabled).toBe(true);
    expect(SETTINGS_DEFAULTS.zohoVerifyFoldersOnBoot).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterVerifyModelOnBoot).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterEnablePromptCache).toBe(false);
    expect(SETTINGS_DEFAULTS.metricsRequireAuth).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterAppTitle).toBe('zoho-triage');
    expect(SETTINGS_DEFAULTS.blockedDomains).toEqual([]);
  });
});

describe('SETTINGS_FORM_SCHEMA', () => {
  it('είναι JSON-serializable — κανένα zod object δεν διαρρέει προς το UI', () => {
    const roundTripped: unknown = JSON.parse(
      JSON.stringify(SETTINGS_FORM_SCHEMA),
    );

    expect(roundTripped).toEqual(SETTINGS_FORM_SCHEMA);
  });

  it('έχει ένα πεδίο ανά ρύθμιση, με label, group, control και env', () => {
    expect(SETTINGS_FORM_SCHEMA.fields.map((field) => field.key)).toEqual([
      ...SETTING_KEYS,
    ]);

    for (const field of SETTINGS_FORM_SCHEMA.fields) {
      expect(field.label.length).toBeGreaterThan(0);
      expect(field.env).toBe(SETTINGS_DEFINITION[field.key].env);
      expect(typeof field.control.type).toBe('string');
      expect(SETTINGS_FORM_SCHEMA.groups.map((group) => group.key)).toContain(
        field.group,
      );
    }
  });

  it('δίνει στο UI τον σωστό τύπο control ανά ρύθμιση', () => {
    const controlOf = (key: string) =>
      SETTINGS_FORM_SCHEMA.fields.find((field) => field.key === key)?.control;

    // T31: ο λογαριασμός επιλέγεται από λίστα (`GET /admin/discovery/mail/
    // accounts`) — ήταν το μοναδικό υποχρεωτικό ID που έμενε να βρεθεί με script.
    expect(controlOf('zohoMailAccountId')?.type).toBe('account-select');
    expect(controlOf('zohoMailInboxFolderId')?.type).toBe('folder-select');
    expect(controlOf('zohoMailSkippedFolderId')?.type).toBe('folder-select');
    expect(controlOf('zohoDeskOrgId')?.type).toBe('org-select');
    expect(controlOf('zohoDeskDefaultDepartmentId')?.type).toBe(
      'department-select',
    );
    expect(controlOf('openRouterModel')?.type).toBe('model-select');
    expect(controlOf('blockedDomains')?.type).toBe('string-list');
    expect(controlOf('dropSenders')?.type).toBe('string-list');
    expect(controlOf('shadowMode')?.type).toBe('boolean');
    expect(controlOf('openRouterAppTitle')?.type).toBe('text');
    expect(controlOf('pollPageSize')).toMatchObject({ type: 'number', min: 1 });
    expect(controlOf('llmSupportConfidenceThreshold')).toMatchObject({
      type: 'number',
      min: 0,
      max: 1,
    });
  });
});

describe('readSettingsFromEnv', () => {
  it('διαβάζει και μετατρέπει τους τύπους από strings', () => {
    const { values, issues } = readSettingsFromEnv({
      POLL_PAGE_SIZE: '25',
      SHADOW_MODE: 'false',
      LLM_SUPPORT_CONFIDENCE_THRESHOLD: '0.9',
      OPENROUTER_APP_URL: 'https://example.com',
      ZOHO_MAIL_ACCOUNT_ID: 'acc-1',
    });

    expect(issues).toEqual([]);
    expect(values.pollPageSize).toBe(25);
    expect(values.shadowMode).toBe(false);
    expect(values.llmSupportConfidenceThreshold).toBe(0.9);
    expect(values.openRouterAppUrl).toBe('https://example.com');
    expect(values.zohoMailAccountId).toBe('acc-1');
  });

  it('παρσάρει comma-separated λίστες όπως πριν — trim, lowercase, χωρίς κενά', () => {
    const { values } = readSettingsFromEnv({
      BLOCKED_DOMAINS: 'blocked-a.com, Blocked-B.com ,',
    });

    expect(values.blockedDomains).toEqual(['blocked-a.com', 'blocked-b.com']);
  });

  it('αγνοεί όσες μεταβλητές λείπουν ή είναι κενές', () => {
    const { values, issues } = readSettingsFromEnv({
      BLOCKED_DOMAINS: '',
      POLL_PAGE_SIZE: undefined,
    });

    expect(issues).toEqual([]);
    expect(Object.keys(values)).toEqual([]);
  });

  it('δεν πετά exception σε άκυρη τιμή — την αναφέρει ως issue', () => {
    const { values, issues } = readSettingsFromEnv({
      POLL_PAGE_SIZE: 'πολλά',
      SHADOW_MODE: 'ναι',
      POLL_MAX_PAGES: '7',
    });

    expect(values).toEqual({ pollMaxPages: 7 });
    expect(issues).toEqual([
      {
        setting: 'pollPageSize',
        env: 'POLL_PAGE_SIZE',
        message: 'πρέπει να είναι αριθμός',
      },
      {
        setting: 'shadowMode',
        env: 'SHADOW_MODE',
        message: 'πρέπει να είναι true ή false',
      },
    ]);
  });

  it('αγνοεί άσχετες μεταβλητές περιβάλλοντος', () => {
    const { values, issues } = readSettingsFromEnv({
      PATH: '/usr/bin',
      MONGO_URI: 'mongodb://localhost:27017/x',
    });

    expect(values).toEqual({});
    expect(issues).toEqual([]);
  });
});
