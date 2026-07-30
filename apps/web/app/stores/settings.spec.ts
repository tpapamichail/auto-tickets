import type { SettingsFormSchema, SettingsView } from '@auto-tickets/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useHealthStore } from './health';
import { useSettingsStore } from './settings';

/**
 * Ένα **αντιπροσωπευτικό** κομμάτι του πραγματικού `GET /admin/settings/schema`
 * — ένα control ανά οικογένεια. Τα ονόματα και τα σχήματα είναι αυτούσια από το
 * `SETTINGS_DEFINITION` του api· τίποτα εδώ δεν εφευρίσκεται.
 */
const SCHEMA: SettingsFormSchema = {
  groups: [
    { key: 'zohoMail', label: 'Zoho Mail' },
    { key: 'zohoDesk', label: 'Zoho Desk' },
    { key: 'openRouter', label: 'OpenRouter' },
    { key: 'rules', label: 'Κανόνες' },
    { key: 'pipeline', label: 'Επεξεργασία' },
  ],
  fields: [
    {
      key: 'zohoMailAccountId',
      label: 'Λογαριασμός Zoho Mail',
      group: 'zohoMail',
      control: { type: 'account-select' },
      env: 'ZOHO_MAIL_ACCOUNT_ID',
      required: true,
      restartRequired: false,
    },
    {
      key: 'zohoMailInboxFolderId',
      label: 'Φάκελος εισερχομένων',
      group: 'zohoMail',
      control: { type: 'folder-select' },
      env: 'ZOHO_MAIL_INBOX_FOLDER_ID',
      required: true,
      restartRequired: false,
    },
    {
      key: 'zohoMailReviewFolderId',
      label: 'Φάκελος ανθρώπινου ελέγχου',
      group: 'zohoMail',
      control: { type: 'folder-select' },
      env: 'ZOHO_MAIL_REVIEW_FOLDER_ID',
      required: true,
      restartRequired: false,
    },
    {
      key: 'zohoDeskDepartments',
      label: 'Αντιστοίχιση τμημάτων',
      group: 'zohoDesk',
      control: { type: 'department-mapping-list' },
      env: 'ZOHO_DESK_DEPARTMENTS',
      required: false,
      restartRequired: false,
      default: [],
    },
    {
      key: 'openRouterModel',
      label: 'Μοντέλο',
      group: 'openRouter',
      control: { type: 'model-select' },
      env: 'OPENROUTER_MODEL',
      required: true,
      restartRequired: false,
    },
    {
      key: 'blockedDomains',
      label: 'Αποκλεισμένα domains',
      group: 'rules',
      control: { type: 'string-list' },
      env: 'BLOCKED_DOMAINS',
      required: false,
      restartRequired: false,
      default: [],
    },
    {
      key: 'shadowMode',
      label: 'Shadow mode',
      group: 'pipeline',
      control: { type: 'boolean' },
      env: 'SHADOW_MODE',
      required: false,
      restartRequired: false,
      default: true,
    },
    {
      key: 'maxContentChars',
      label: 'Μέγιστοι χαρακτήρες κειμένου',
      group: 'pipeline',
      control: { type: 'number', min: 1 },
      env: 'MAX_CONTENT_CHARS',
      required: false,
      restartRequired: false,
      default: 6000,
    },
  ],
};

function view(overrides: Partial<SettingsView> = {}): SettingsView {
  return {
    values: {
      zohoMailAccountId: '1234567890',
      zohoMailInboxFolderId: 'folder-inbox',
      zohoMailReviewFolderId: 'folder-review',
      zohoDeskDepartments: [
        {
          key: 'support',
          label: 'Υποστήριξη',
          description: 'Τεχνικά αιτήματα πελατών.',
          zohoDepartmentId: 'dep-1',
        },
      ],
      openRouterModel: 'openai/gpt-4o-mini',
      blockedDomains: ['spam.example'],
      shadowMode: true,
      maxContentChars: 6000,
    },
    version: 7,
    resolvedFrom: {
      zohoMailAccountId: 'db',
      zohoMailInboxFolderId: 'env',
      zohoMailReviewFolderId: 'db',
      zohoDeskDepartments: 'db',
      openRouterModel: 'db',
      blockedDomains: 'default',
      shadowMode: 'env',
      maxContentChars: 'default',
    },
    ready: true,
    problems: [],
    ...overrides,
  };
}

interface FetchErrorLike extends Error {
  statusCode?: number;
  data?: unknown;
}

function fetchError(statusCode: number, data: unknown): FetchErrorLike {
  const error = new Error(`HTTP ${statusCode}`) as FetchErrorLike;
  error.statusCode = statusCode;
  error.data = data;
  return error;
}

interface FetchOptions {
  method?: string;
  body?: unknown;
}

type Handler = (url: string, options?: FetchOptions) => Promise<unknown>;

/**
 * Ένα `$fetch` που απαντά **ανά URL**: το store χτυπά τρία διαφορετικά
 * endpoints (τιμές, schema, readiness) και τα tests πρέπει να μπορούν να
 * αλλάξουν μόνο ένα από αυτά.
 */
function stubFetch(handler: Handler): ReturnType<typeof vi.fn> {
  const mock = vi.fn(handler);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

function defaultHandler(current: () => SettingsView): Handler {
  return (url, options) => {
    if (url === '/api/admin/settings/schema') {
      return Promise.resolve(SCHEMA);
    }
    if (url === '/api/admin/settings') {
      if (options?.method === 'PUT') {
        return Promise.resolve(current());
      }
      return Promise.resolve(current());
    }
    if (url === '/api/health/ready') {
      return Promise.resolve({ status: 'ok' });
    }
    return Promise.reject(new Error(`αναπάντεχο URL: ${url}`));
  };
}

async function loadedStore(current: () => SettingsView = () => view()) {
  stubFetch(defaultHandler(current));
  const store = useSettingsStore();
  await store.load();
  return store;
}

describe('useSettingsStore — φόρτωση', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('φέρνει τιμές και schema μαζί, με μία κλήση στο καθένα', async () => {
    const mock = stubFetch(defaultHandler(() => view()));
    const store = useSettingsStore();

    await store.load();

    const urls = mock.mock.calls.map((call) => call[0]);
    expect(urls).toContain('/api/admin/settings');
    expect(urls).toContain('/api/admin/settings/schema');
    expect(store.status).toBe('ready');
    expect(store.version).toBe(7);
    expect(store.groups.map((group) => group.key)).toEqual([
      'zohoMail',
      'zohoDesk',
      'openRouter',
      'rules',
      'pipeline',
    ]);
  });

  it('ο draft ξεκινά ίσος με τις αποθηκευμένες τιμές — καμία αλλαγή πριν αγγίξει ο χρήστης', async () => {
    const store = await loadedStore();

    expect(store.draft.shadowMode).toBe(true);
    expect(store.changedKeys).toEqual([]);
    expect(store.isDirty).toBe(false);
  });

  it('ο draft είναι αντίγραφο: αλλαγή σε ένθετη λίστα δεν μολύνει τα saved', async () => {
    const store = await loadedStore();

    const departments = store.draft.zohoDeskDepartments as { label: string }[];
    departments[0]!.label = 'Άλλο';

    expect(
      (store.saved.zohoDeskDepartments as { label: string }[])[0]!.label,
    ).toBe('Υποστήριξη');
  });

  it('σε αποτυχία φόρτωσης λέει ότι απέτυχε — δεν δείχνει άδεια φόρμα σαν να μην υπάρχουν ρυθμίσεις', async () => {
    stubFetch(() => Promise.reject(fetchError(502, { message: 'κάτω' })));
    const store = useSettingsStore();

    await store.load();

    expect(store.status).toBe('error');
    expect(store.loadError).toContain('κάτω');
  });

  it('ονομάζει τις υποχρεωτικές ρυθμίσεις που λείπουν — αυτές κρατούν το σύστημα αρύθμιστο', async () => {
    const store = await loadedStore(() =>
      view({
        values: { shadowMode: true, zohoMailAccountId: '  ' },
        ready: false,
        problems: [
          {
            code: 'MISSING_SETTING',
            setting: 'openRouterModel',
            detail: 'Η υποχρεωτική ρύθμιση "openRouterModel" δεν έχει οριστεί.',
          },
        ],
      }),
    );

    expect(store.missingRequired).toEqual([
      'zohoMailAccountId',
      'zohoMailInboxFolderId',
      'zohoMailReviewFolderId',
      'openRouterModel',
    ]);
    expect(store.ready).toBe(false);
  });
});

describe('useSettingsStore — changedKeys', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('πιάνει αλλαγή σε πρωτόγονη τιμή', async () => {
    const store = await loadedStore();

    store.setValue('shadowMode', false);

    expect(store.changedKeys).toEqual(['shadowMode']);
    expect(store.isDirty).toBe(true);
  });

  it('επιστροφή στην αρχική τιμή σβήνει την αλλαγή — δεν μένει «βρώμικο» για πάντα', async () => {
    const store = await loadedStore();

    store.setValue('maxContentChars', 8000);
    store.setValue('maxContentChars', 6000);

    expect(store.changedKeys).toEqual([]);
  });

  it('νέα λίστα με ίδια περιεχόμενα δεν είναι αλλαγή — αλλιώς κάθε render θα έστελνε PUT', async () => {
    const store = await loadedStore();

    store.setValue('blockedDomains', ['spam.example']);

    expect(store.changedKeys).toEqual([]);
  });

  it('διαφορετική σειρά στη λίστα είναι αλλαγή — η σειρά των τμημάτων έχει νόημα', async () => {
    const store = await loadedStore();

    store.setValue('blockedDomains', ['a.example', 'spam.example']);
    expect(store.changedKeys).toEqual(['blockedDomains']);

    store.setValue('blockedDomains', ['spam.example', 'a.example']);
    expect(store.changedKeys).toEqual(['blockedDomains']);
  });

  it('πιάνει αλλαγή σε πεδίο αντικειμένου μέσα σε λίστα', async () => {
    const store = await loadedStore();

    store.setValue('zohoDeskDepartments', [
      {
        key: 'support',
        label: 'Υποστήριξη',
        description: 'Άλλη περιγραφή.',
        zohoDepartmentId: 'dep-1',
      },
    ]);

    expect(store.changedKeys).toEqual(['zohoDeskDepartments']);
  });

  it('ίδιο αντικείμενο με διαφορετική σειρά κλειδιών δεν είναι αλλαγή', async () => {
    const store = await loadedStore();

    store.setValue('zohoDeskDepartments', [
      {
        zohoDepartmentId: 'dep-1',
        description: 'Τεχνικά αιτήματα πελατών.',
        label: 'Υποστήριξη',
        key: 'support',
      },
    ]);

    expect(store.changedKeys).toEqual([]);
  });

  it('ρύθμιση που δεν είχε καθόλου τιμή μετρά ως αλλαγή μόλις πάρει μία', async () => {
    const store = await loadedStore(() =>
      view({ values: { shadowMode: true } }),
    );

    store.setValue('openRouterModel', 'openai/gpt-4o-mini');

    expect(store.changedKeys).toEqual(['openRouterModel']);
  });

  it('reset() επαναφέρει τον draft στα αποθηκευμένα', async () => {
    const store = await loadedStore();

    store.setValue('shadowMode', false);
    store.reset();

    expect(store.draft.shadowMode).toBe(true);
    expect(store.changedKeys).toEqual([]);
  });
});

describe('useSettingsStore — αποθήκευση', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('στέλνει PUT μόνο με τα αλλαγμένα κλειδιά — ποτέ ολόκληρο το αντικείμενο', async () => {
    const mock = stubFetch(defaultHandler(() => view()));
    const store = useSettingsStore();
    await store.load();

    store.setValue('shadowMode', false);
    store.setValue('maxContentChars', 8000);
    await store.save();

    const put = mock.mock.calls.find((call) => call[1]?.method === 'PUT');
    expect(put).toBeDefined();
    expect(put?.[0]).toBe('/api/admin/settings');
    expect(put?.[1]?.body).toEqual({
      expectedVersion: 7,
      values: { shadowMode: false, maxContentChars: 8000 },
    });
  });

  it('χωρίς αλλαγές δεν χτυπά καθόλου το api', async () => {
    const mock = stubFetch(defaultHandler(() => view()));
    const store = useSettingsStore();
    await store.load();
    mock.mockClear();

    await store.save();

    expect(mock).not.toHaveBeenCalled();
  });

  it('μετά από επιτυχία τα saved έρχονται από την απάντηση και ο draft παύει να είναι βρώμικος', async () => {
    let current = view();
    stubFetch((url, options) => {
      if (url === '/api/admin/settings/schema') return Promise.resolve(SCHEMA);
      if (url === '/api/health/ready') return Promise.resolve({ status: 'ok' });
      if (url === '/api/admin/settings' && options?.method === 'PUT') {
        current = view({
          values: { ...view().values, shadowMode: false },
          version: 8,
        });
        return Promise.resolve(current);
      }
      return Promise.resolve(current);
    });
    const store = useSettingsStore();
    await store.load();

    store.setValue('shadowMode', false);
    const ok = await store.save();

    expect(ok).toBe(true);
    expect(store.version).toBe(8);
    expect(store.saved.shadowMode).toBe(false);
    expect(store.changedKeys).toEqual([]);
    expect(store.saveStatus).toBe('saved');
  });

  it('μετά από επιτυχία ξαναρωτά το health — η αποθήκευση μπορεί να έλυσε το UNCONFIGURED', async () => {
    const mock = stubFetch(defaultHandler(() => view()));
    const store = useSettingsStore();
    const health = useHealthStore();
    await store.load();
    mock.mockClear();

    store.setValue('shadowMode', false);
    await store.save();

    expect(mock.mock.calls.map((call) => call[0])).toContain(
      '/api/health/ready',
    );
    expect(health.status).toBe('ok');
  });
});

describe('useSettingsStore — σφάλματα του PUT', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function saving(error: FetchErrorLike) {
    stubFetch((url, options) => {
      if (url === '/api/admin/settings/schema') return Promise.resolve(SCHEMA);
      if (url === '/api/health/ready') return Promise.resolve({ status: 'ok' });
      if (url === '/api/admin/settings' && options?.method === 'PUT') {
        return Promise.reject(error);
      }
      return Promise.resolve(view());
    });
    const store = useSettingsStore();
    await store.load();
    store.setValue('openRouterModel', 'openai/gpt-3.5-turbo');
    const ok = await store.save();
    return { store, ok };
  }

  it('422 MODEL_UNSUPPORTED κάθεται πάνω στο πεδίο, με το μήνυμα του api', async () => {
    const { store, ok } = await saving(
      fetchError(422, {
        statusCode: 422,
        problems: [
          {
            code: 'MODEL_UNSUPPORTED',
            setting: 'openRouterModel',
            detail:
              'Το μοντέλο "openai/gpt-3.5-turbo" δεν υποστηρίζει structured_outputs.',
          },
        ],
      }),
    );

    expect(ok).toBe(false);
    expect(store.fieldErrors.openRouterModel).toEqual([
      'Το μοντέλο "openai/gpt-3.5-turbo" δεν υποστηρίζει structured_outputs.',
    ]);
    expect(store.saveError).toBeNull();
  });

  it('422 FOLDER_NOT_FOUND δείχνει σε ποιον φάκελο έγινε το λάθος', async () => {
    const { store } = await saving(
      fetchError(422, {
        statusCode: 422,
        problems: [
          {
            code: 'FOLDER_NOT_FOUND',
            setting: 'zohoMailReviewFolderId',
            detail: 'Ο φάκελος δεν βρέθηκε στον λογαριασμό.',
          },
        ],
      }),
    );

    expect(store.fieldErrors.zohoMailReviewFolderId).toEqual([
      'Ο φάκελος δεν βρέθηκε στον λογαριασμό.',
    ]);
  });

  it('422 DEPARTMENT_NOT_IN_ORG με δύο άκυρες γραμμές δείχνει και τα δύο μηνύματα στο ίδιο πεδίο', async () => {
    const { store } = await saving(
      fetchError(422, {
        statusCode: 422,
        problems: [
          {
            code: 'DEPARTMENT_NOT_IN_ORG',
            setting: 'zohoDeskDepartments',
            detail: 'Το τμήμα "sales" δείχνει στο department "dep-9".',
          },
          {
            code: 'DEPARTMENT_NOT_IN_ORG',
            setting: 'zohoDeskDepartments',
            detail: 'Το τμήμα "support" δείχνει στο department "dep-8".',
          },
        ],
      }),
    );

    expect(store.fieldErrors.zohoDeskDepartments).toEqual([
      'Το τμήμα "sales" δείχνει στο department "dep-9".',
      'Το τμήμα "support" δείχνει στο department "dep-8".',
    ]);
  });

  it('422 για ρύθμιση που δεν υπάρχει στη φόρμα δεν εξαφανίζεται — γίνεται γενικό σφάλμα', async () => {
    const { store } = await saving(
      fetchError(422, {
        statusCode: 422,
        problems: [
          {
            code: 'MISSING_SETTING',
            setting: '(άγνωστη)',
            detail: 'Δεν διαβάστηκαν καθόλου ρυθμίσεις.',
          },
        ],
      }),
    );

    expect(store.saveError).toContain('Δεν διαβάστηκαν καθόλου ρυθμίσεις.');
  });

  it('400 του zod χαρτογραφείται κι αυτό ανά πεδίο', async () => {
    const { store } = await saving(
      fetchError(400, {
        statusCode: 400,
        message: 'Οι ρυθμίσεις που στάλθηκαν δεν είναι έγκυρες.',
        errors: [
          { setting: 'openRouterModel', message: 'είναι υποχρεωτικό πεδίο' },
        ],
      }),
    );

    expect(store.fieldErrors.openRouterModel).toEqual([
      'είναι υποχρεωτικό πεδίο',
    ]);
  });

  it('400 που δεν αφορά ρύθμιση (expectedVersion) γίνεται γενικό σφάλμα, όχι αόρατο', async () => {
    const { store } = await saving(
      fetchError(400, {
        statusCode: 400,
        message: 'Οι ρυθμίσεις που στάλθηκαν δεν είναι έγκυρες.',
        errors: [
          {
            setting: 'expectedVersion',
            message: 'πρέπει να είναι μη αρνητικός ακέραιος',
          },
        ],
      }),
    );

    expect(store.fieldErrors.expectedVersion).toBeUndefined();
    expect(store.saveError).toContain('expectedVersion');
    expect(store.saveError).toContain('πρέπει να είναι μη αρνητικός ακέραιος');
  });

  it('409 λέει ότι οι ρυθμίσεις άλλαξαν αλλού και κρατά ό,τι πληκτρολόγησε ο χρήστης', async () => {
    const { store } = await saving(
      fetchError(409, {
        statusCode: 409,
        message: 'Οι ρυθμίσεις άλλαξαν από αλλού.',
        expectedVersion: 7,
        currentVersion: 9,
      }),
    );

    expect(store.saveError).toContain('άλλαξαν');
    expect(store.draft.openRouterModel).toBe('openai/gpt-3.5-turbo');
    expect(store.saveStatus).toBe('error');
  });

  it('σφάλμα δικτύου δεν αφήνει τη φόρμα σιωπηλή', async () => {
    const { store } = await saving(new Error('fetch failed'));

    expect(store.saveError).not.toBeNull();
    expect(store.saveStatus).toBe('error');
  });

  it('αλλαγή του πεδίου σβήνει το σφάλμα του — ο χρήστης βλέπει ότι το άκουσε η φόρμα', async () => {
    const { store } = await saving(
      fetchError(422, {
        statusCode: 422,
        problems: [
          {
            code: 'MODEL_UNSUPPORTED',
            setting: 'openRouterModel',
            detail: 'Δεν υποστηρίζει structured_outputs.',
          },
        ],
      }),
    );

    store.setValue('openRouterModel', 'openai/gpt-4o');

    expect(store.fieldErrors.openRouterModel).toBeUndefined();
  });
});
