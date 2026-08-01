import type {
  ReplayPreviewResponse,
  ReplayResultView,
  ReplayResultsView,
  ReplayRun,
  ReplayRunListView,
  SettingsFormSchema,
  SettingsView,
} from '@auto-tickets/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  REPLAY_ENDPOINT,
  REPLAY_POLL_INTERVAL_MS,
  useReplayStore,
} from './replay';

/**
 * Το schema των ρυθμίσεων όπως το δίνει το `GET /admin/settings/schema` — μόνο
 * τα πεδία που αφορούν το πείραμα, συν δύο άσχετα ώστε το test να δείξει ότι η
 * φόρμα δεν τα μαζεύει όλα.
 */
const SCHEMA: SettingsFormSchema = {
  groups: [
    { key: 'openRouter', label: 'OpenRouter' },
    { key: 'classification', label: 'Ταξινόμηση' },
  ] as SettingsFormSchema['groups'],
  fields: [
    {
      key: 'openRouterModel',
      label: 'Μοντέλο',
      help: 'Πρέπει να υποστηρίζει structured_outputs (D10).',
      group: 'openRouter',
      control: { type: 'model-select' },
      env: 'OPENROUTER_MODEL',
      required: true,
      restartRequired: false,
    },
    {
      key: 'openRouterTemperature',
      label: 'Θερμοκρασία μοντέλου',
      group: 'openRouter',
      control: { type: 'number', min: 0, max: 2, step: 0.1 },
      env: 'OPENROUTER_TEMPERATURE',
      required: false,
      restartRequired: false,
    },
    {
      key: 'openRouterAppUrl',
      label: 'URL εφαρμογής',
      group: 'openRouter',
      control: { type: 'text' },
      env: 'OPENROUTER_APP_URL',
      required: false,
      restartRequired: false,
    },
    {
      key: 'llmSupportConfidenceThreshold',
      label: 'Κατώφλι εμπιστοσύνης για SUPPORT',
      group: 'classification',
      control: { type: 'number', min: 0, max: 1, step: 0.05 },
      env: 'LLM_SUPPORT_CONFIDENCE_THRESHOLD',
      required: false,
      restartRequired: false,
    },
    {
      key: 'llmCircuitBreakerFailures',
      label: 'Αποτυχίες πριν ανοίξει ο διακόπτης',
      group: 'classification',
      control: { type: 'number', min: 1, max: 100, step: 1 },
      env: 'LLM_CIRCUIT_BREAKER_FAILURES',
      required: false,
      restartRequired: false,
    },
    {
      key: 'zohoDeskDepartments',
      label: 'Τμήματα',
      group: 'classification',
      control: { type: 'department-mapping-list' },
      env: 'ZOHO_DESK_DEPARTMENTS',
      required: false,
      restartRequired: false,
    },
  ] as SettingsFormSchema['fields'],
};

const VALUES: SettingsView = {
  values: {
    openRouterModel: 'openai/gpt-4o-mini',
    openRouterTemperature: 0,
    llmSupportConfidenceThreshold: 0.75,
    llmCircuitBreakerFailures: 5,
  },
  version: 7,
  resolvedFrom: {},
  ready: true,
  problems: [],
} as unknown as SettingsView;

const PREVIEW: ReplayPreviewResponse = {
  matched: 120,
  eligible: 100,
  ineligible: 20,
  tokenEstimate: { inputTokens: 120_000, outputTokens: 18_000 },
};

function run(overrides: Partial<ReplayRun> = {}): ReplayRun {
  return {
    id: 'run-1',
    filters: { limit: 500 },
    candidateConfig: {
      model: 'openai/gpt-4o-mini',
      temperature: 0,
      llmSupportConfidenceThreshold: 0.75,
      llmNotSupportConfidenceThreshold: 0.85,
      llmDepartmentConfidenceThreshold: 0.7,
      llmSkippedRuleConfidenceThreshold: 0.7,
      zohoDeskDepartments: [],
      zohoMailSkippedRules: [],
      zohoDeskPriorities: [],
    },
    counters: {
      matched: 120,
      eligible: 100,
      ineligible: 20,
      processed: 10,
      changed: 3,
      failed: 1,
    },
    status: 'RUNNING',
    promptVersion: 'v3',
    settingsVersion: 7,
    createdAt: '2026-07-31T09:00:00.000Z',
    updatedAt: '2026-07-31T09:01:00.000Z',
    ...overrides,
  };
}

function result(overrides: Partial<ReplayResultView> = {}): ReplayResultView {
  return {
    id: 'res-1',
    runId: 'run-1',
    auditId: 'audit-1',
    zohoMessageId: 'msg-1',
    oldDecision: {
      classification: null,
      status: 'SKIPPED',
      decisionPath: 'LLM',
    },
    newDecision: null,
    changed: false,
    changedFields: [],
    usage: { inputTokens: 1000, outputTokens: 100 },
    createdAt: '2026-07-31T09:00:10.000Z',
    message: {
      subject: 'Δεν ανοίγει το site',
      fromAddress: 'pelatis@example.com',
      receivedTime: '2026-07-29T09:00:00.000Z',
    },
    ...overrides,
  };
}

const RESULTS: ReplayResultsView = {
  items: [result()],
  total: 1,
  page: 1,
  pageSize: 25,
};

const RUN_LIST: ReplayRunListView = {
  items: [run()],
  total: 1,
  page: 1,
  pageSize: 25,
};

interface Call {
  url: string;
  options?: { method?: string; body?: unknown; query?: Record<string, unknown> };
}

/**
 * Ένα `$fetch` που απαντά ανά URL. Ό,τι δεν καλυφθεί απαντά `404`-σαν
 * σφάλμα, ώστε μια κλήση που δεν περιμέναμε να μη σβήνει σιωπηλά.
 */
function stubFetch(
  routes: Record<string, (call: Call) => Promise<unknown>>,
): { calls: Call[]; mock: ReturnType<typeof vi.fn> } {
  const calls: Call[] = [];

  const mock = vi.fn((url: string, options?: Call['options']) => {
    calls.push({ url, ...(options !== undefined ? { options } : {}) });

    const route = Object.entries(routes).find(([key]) => matches(url, key));

    if (route === undefined) {
      return Promise.reject(
        Object.assign(new Error(`χωρίς stub: ${url}`), { statusCode: 404 }),
      );
    }

    return route[1]({ url, ...(options !== undefined ? { options } : {}) });
  });

  vi.stubGlobal('$fetch', mock);
  return { calls, mock };
}

function matches(url: string, pattern: string): boolean {
  return url === pattern;
}

const SETTINGS_ROUTES = {
  '/api/admin/settings': () => Promise.resolve(VALUES),
  '/api/admin/settings/schema': () => Promise.resolve(SCHEMA),
};

describe('useReplayStore — η φόρμα του πειράματος', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('χτίζει τα πεδία overrides από το settings schema — ετικέτες και όρια από εκεί', async () => {
    stubFetch(SETTINGS_ROUTES);
    const store = useReplayStore();

    await store.loadForm();

    const keys = store.overrideFields.map((field) => field.key);
    expect(keys).toEqual([
      'model',
      'temperature',
      'llmSupportConfidenceThreshold',
    ]);

    const temperature = store.overrideFields[1];
    expect(temperature?.label).toBe('Θερμοκρασία μοντέλου');
    expect(temperature?.control).toEqual({
      type: 'number',
      min: 0,
      max: 2,
      step: 0.1,
    });
  });

  it('δείχνει την τρέχουσα τιμή κάθε πεδίου — το κενό σημαίνει «όπως τώρα»', async () => {
    stubFetch(SETTINGS_ROUTES);
    const store = useReplayStore();

    await store.loadForm();

    expect(store.overrideFields[0]?.current).toBe('openai/gpt-4o-mini');
    expect(store.overrideFields[2]?.current).toBe(0.75);
    expect(store.overrides).toEqual({});
  });

  it('v1 — οι τρεις λίστες δεν επεξεργάζονται στη φόρμα του πειράματος', async () => {
    stubFetch(SETTINGS_ROUTES);
    const store = useReplayStore();

    await store.loadForm();

    expect(
      store.overrideFields.some((field) => field.key === 'zohoDeskDepartments'),
    ).toBe(false);
  });

  it('στέλνει στην προεπισκόπηση μόνο ό,τι όρισε ο χειριστής', async () => {
    const { calls } = stubFetch({
      ...SETTINGS_ROUTES,
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
    });
    const store = useReplayStore();

    await store.loadForm();
    store.setOverride('temperature', 0.2);
    store.setOverride('model', '');
    store.setFilter({ status: 'NEEDS_REVIEW' });

    await store.runPreview();

    const call = calls.at(-1);
    expect(call?.url).toBe(`${REPLAY_ENDPOINT}/preview`);
    expect(call?.options?.body).toEqual({
      filters: { status: 'NEEDS_REVIEW' },
      overrides: { temperature: 0.2 },
    });
  });

  it('κρατά την προεπισκόπηση με τα νούμερα του κόστους', async () => {
    stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
    });
    const store = useReplayStore();

    await store.runPreview();

    expect(store.previewStatus).toBe('ready');
    expect(store.preview).toEqual(PREVIEW);
  });

  it('κάθε αλλαγή φίλτρου ή override ακυρώνει την προεπισκόπηση', async () => {
    stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
    });
    const store = useReplayStore();

    await store.runPreview();
    expect(store.preview).not.toBeNull();

    store.setFilter({ limit: 50 });
    expect(store.preview).toBeNull();

    await store.runPreview();
    store.setOverride('temperature', 0.4);
    expect(store.preview).toBeNull();
  });

  it('422 στην προεπισκόπηση δείχνει ποια παράμετρος δεν έγινε δεκτή', async () => {
    stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () =>
        Promise.reject({
          statusCode: 422,
          data: {
            statusCode: 422,
            message: 'Το αίτημα δεν έγινε δεκτό.',
            errors: [
              {
                param: 'overrides.temperature',
                message: 'πρέπει να είναι από 0 έως 2',
              },
            ],
          },
        }),
    });
    const store = useReplayStore();

    await store.runPreview();

    expect(store.previewStatus).toBe('error');
    expect(store.previewError).toContain('overrides.temperature');
    expect(store.previewError).toContain('από 0 έως 2');
  });
});

describe('useReplayStore — η εκκίνηση του run', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('δεν ξεκινά run χωρίς προεπισκόπηση — το κόστος φαίνεται πρώτα (D34)', async () => {
    const { mock } = stubFetch({
      [REPLAY_ENDPOINT]: () => Promise.resolve(run()),
    });
    const store = useReplayStore();

    const id = await store.createRun();

    expect(id).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });

  it('δεν ξεκινά run όταν η προεπισκόπηση βρήκε μηδέν επιλέξιμα', async () => {
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () =>
        Promise.resolve({ ...PREVIEW, eligible: 0 }),
      [REPLAY_ENDPOINT]: () => Promise.resolve(run()),
    });
    const store = useReplayStore();

    await store.runPreview();
    const id = await store.createRun();

    expect(id).toBeNull();
    expect(calls.filter((call) => call.url === REPLAY_ENDPOINT)).toHaveLength(0);
  });

  it('στέλνει το ίδιο σώμα με την προεπισκόπηση και επιστρέφει το id του run', async () => {
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
      [REPLAY_ENDPOINT]: () => Promise.resolve(run({ id: 'run-42' })),
    });
    const store = useReplayStore();

    store.setOverride('model', 'anthropic/claude-3-5-haiku');
    await store.runPreview();
    const id = await store.createRun();

    expect(id).toBe('run-42');

    const previewCall = calls.find((call) => call.url.endsWith('/preview'));
    const createCall = calls.find((call) => call.url === REPLAY_ENDPOINT);
    expect(createCall?.options?.method).toBe('POST');
    expect(createCall?.options?.body).toEqual(previewCall?.options?.body);
  });

  it('409 δείχνει ποιο run τρέχει ήδη, ώστε το UI να δώσει τον σύνδεσμό του', async () => {
    stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
      [REPLAY_ENDPOINT]: () =>
        Promise.reject({
          statusCode: 409,
          data: {
            statusCode: 409,
            message: 'Τρέχει ήδη ένα πείραμα.',
            activeRunId: 'run-7',
          },
        }),
    });
    const store = useReplayStore();

    await store.runPreview();
    const id = await store.createRun();

    expect(id).toBeNull();
    expect(store.conflictRunId).toBe('run-7');
    expect(store.createError).toContain('Τρέχει ήδη ένα πείραμα');
  });

  it('422 στο create δείχνει ποια ρύθμιση του πειράματος δεν έγινε δεκτή', async () => {
    stubFetch({
      [`${REPLAY_ENDPOINT}/preview`]: () => Promise.resolve(PREVIEW),
      [REPLAY_ENDPOINT]: () =>
        Promise.reject({
          statusCode: 422,
          data: {
            statusCode: 422,
            message: 'Το υποψήφιο μοντέλο δεν μπορεί να τρέξει το πείραμα.',
            errors: [
              {
                param: 'overrides.model',
                message: 'δεν υποστηρίζει structured_outputs',
              },
            ],
          },
        }),
    });
    const store = useReplayStore();

    await store.runPreview();
    await store.createRun();

    expect(store.createError).toContain('overrides.model');
    expect(store.createError).toContain('structured_outputs');
    expect(store.conflictRunId).toBeNull();
  });
});

describe('useReplayStore — πρόοδος και λίστα', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('φέρνει τη λίστα των runs σελιδοποιημένα', async () => {
    const { calls } = stubFetch({
      [REPLAY_ENDPOINT]: () => Promise.resolve(RUN_LIST),
    });
    const store = useReplayStore();

    await store.loadRuns();

    expect(store.runs).toEqual(RUN_LIST.items);
    expect(store.runsTotal).toBe(1);
    expect(calls.at(-1)?.options?.query).toEqual({ page: 1, pageSize: 25 });
  });

  it('404 στο run δεν είναι σφάλμα δικτύου — είναι «δεν υπάρχει»', async () => {
    stubFetch({});
    const store = useReplayStore();

    await store.loadRun('run-χ');

    expect(store.runStatus).toBe('not-found');
  });

  it('το polling ρωτά όσο το run τρέχει και σταματά στο DONE', async () => {
    vi.useFakeTimers();
    let status: ReplayRun['status'] = 'RUNNING';
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/run-1`]: () => Promise.resolve(run({ status })),
    });
    const store = useReplayStore();

    store.startRunPolling('run-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.run?.status).toBe('RUNNING');

    await vi.advanceTimersByTimeAsync(REPLAY_POLL_INTERVAL_MS);
    const whileRunning = calls.length;
    expect(whileRunning).toBeGreaterThan(1);

    status = 'DONE';
    await vi.advanceTimersByTimeAsync(REPLAY_POLL_INTERVAL_MS);
    const atDone = calls.length;

    await vi.advanceTimersByTimeAsync(REPLAY_POLL_INTERVAL_MS * 5);
    expect(calls.length).toBe(atDone);
    expect(store.run?.status).toBe('DONE');
  });

  it('το polling σταματά και στο FAILED, κρατώντας το σφάλμα ορατό', async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/run-1`]: () =>
        Promise.resolve(
          run({ status: 'FAILED', error: 'BREAKER_OPEN: ο διακόπτης άνοιξε' }),
        ),
    });
    const store = useReplayStore();

    store.startRunPolling('run-1');
    await vi.advanceTimersByTimeAsync(0);
    const afterFirst = calls.length;

    await vi.advanceTimersByTimeAsync(REPLAY_POLL_INTERVAL_MS * 5);

    expect(calls.length).toBe(afterFirst);
    expect(store.run?.error).toContain('BREAKER_OPEN');
  });

  it('το polling δεν φέρνει ποτέ αποτελέσματα — μόνο τους μετρητές', async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/run-1`]: () => Promise.resolve(run()),
    });
    const store = useReplayStore();

    store.startRunPolling('run-1');
    await vi.advanceTimersByTimeAsync(REPLAY_POLL_INTERVAL_MS * 3);
    store.stopRunPolling();

    expect(calls.every((call) => !call.url.endsWith('/results'))).toBe(true);
  });
});

describe('useReplayStore — τα αποτελέσματα', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('φέρνει μόνο τα αλλαγμένα by default — αυτός είναι ο λόγος ύπαρξης του πίνακα', async () => {
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/run-1/results`]: () => Promise.resolve(RESULTS),
    });
    const store = useReplayStore();

    await store.loadResults('run-1');

    expect(store.resultsChanged).toBe('true');
    expect(calls.at(-1)?.options?.query).toEqual({
      changed: 'true',
      page: 1,
      pageSize: 25,
    });
    expect(store.results).toEqual(RESULTS.items);
  });

  it('η εναλλαγή φίλτρου ξαναφέρνει από την πρώτη σελίδα', async () => {
    const { calls } = stubFetch({
      [`${REPLAY_ENDPOINT}/run-1/results`]: () =>
        Promise.resolve({ ...RESULTS, page: 3 }),
    });
    const store = useReplayStore();

    await store.loadResults('run-1');
    await store.setResultsPage(3);
    await store.setResultsChanged('all');

    expect(calls.at(-1)?.options?.query).toEqual({
      changed: 'all',
      page: 1,
      pageSize: 25,
    });
  });

  it('σφάλμα στα αποτελέσματα φαίνεται και δεν αδειάζει σιωπηλά τον πίνακα', async () => {
    let ok = true;
    stubFetch({
      [`${REPLAY_ENDPOINT}/run-1/results`]: () =>
        ok
          ? Promise.resolve(RESULTS)
          : Promise.reject({ statusCode: 500, data: { message: 'χάλασε' } }),
    });
    const store = useReplayStore();

    await store.loadResults('run-1');
    ok = false;
    await store.loadResults('run-1');

    expect(store.resultsStatus).toBe('error');
    expect(store.resultsError).toContain('χάλασε');
    expect(store.results).toEqual(RESULTS.items);
  });
});
