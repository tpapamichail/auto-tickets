import type {
  MessageListView,
  OperatorAction,
  OperatorActionResponse,
  ProcessedMessageDetail,
  ProcessedMessageListItem,
} from '@auto-tickets/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TRIAGE_SEARCH_DEBOUNCE_MS, useTriageStore } from './triage';

function listItem(
  overrides: Partial<ProcessedMessageListItem> = {},
): ProcessedMessageListItem {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: null,
    folderId: 'folder-1',
    fromAddress: 'pelatis@example.com',
    subject: 'Δεν ανοίγει το site',
    receivedTime: '2026-07-29T09:00:00.000Z',
    status: 'TICKETED',
    decisionPath: 'LLM',
    deskTicketId: '1234',
    attempts: 1,
    shadowMode: false,
    // D29 — τα fixtures τρέχουν στην πλήρη λειτουργία· η δοκιμαστική
    // δηλώνεται ρητά όπου κάποιο test τη χρειάζεται.
    deskWritesEnabled: true,
    skippedRuleKey: null,
    // D37 — το wire κουβαλά πάντα τα δύο πεδία· «άγνωστος λόγος» είναι null.
    decisionReason: null,
    decisionDetail: null,
    decision: { category: 'hosting', department: 'support', confidence: 0.9 },
    createdAt: '2026-07-29T09:00:01.000Z',
    updatedAt: '2026-07-29T09:00:02.000Z',
    ...overrides,
  };
}

function listView(
  overrides: Partial<MessageListView> = {},
): MessageListView {
  return {
    items: [listItem()],
    total: 1,
    page: 1,
    pageSize: 25,
    ...overrides,
  };
}

function detailView(
  overrides: Partial<ProcessedMessageDetail> = {},
): ProcessedMessageDetail {
  return {
    ...listItem(),
    decision: null,
    lastError: null,
    audits: [],
    // D33 — το ίχνος ενεργειών χειριστή· κενό όσο κανείς δεν έχει ενεργήσει.
    operatorActions: [],
    ...overrides,
  };
}

interface FetchErrorLike extends Error {
  statusCode?: number;
  data?: unknown;
}

function fetchError(statusCode: number, data?: unknown): FetchErrorLike {
  const error = new Error(`HTTP ${statusCode}`) as FetchErrorLike;
  error.statusCode = statusCode;
  error.data = data;
  return error;
}

/** Οι κλήσεις που έγιναν, ως URL — εκεί φαίνεται το query string του store. */
let calls: string[] = [];

function stubFetch(
  impl: (url: string) => Promise<unknown> = () =>
    Promise.resolve(listView()),
): ReturnType<typeof vi.fn> {
  const mock = vi.fn((url: string) => {
    calls.push(url);
    return impl(url);
  });
  vi.stubGlobal('$fetch', mock);
  return mock;
}

/** Το τελευταίο URL λίστας, σπασμένο σε params. */
function lastQuery(): URLSearchParams {
  const url = calls[calls.length - 1] ?? '';
  return new URLSearchParams(url.slice(url.indexOf('?') + 1));
}

describe('useTriageStore — η λίστα', () => {
  beforeEach(() => {
    calls = [];
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ξεκινά άδειο και χωρίς φίλτρα — τίποτα δεν ισχυρίζεται πριν την πρώτη απάντηση', () => {
    const store = useTriageStore();

    expect(store.listStatus).toBe('idle');
    expect(store.items).toEqual([]);
    expect(store.isFiltered).toBe(false);
    expect(store.filters.page).toBe(1);
  });

  it('φορτώνει την προεπιλεγμένη προβολή με σελίδα και μέγεθος, χωρίς φίλτρα', async () => {
    stubFetch();
    const store = useTriageStore();

    await store.fetchList();

    expect(calls[0]?.startsWith('/api/admin/messages?')).toBe(true);
    expect(lastQuery().get('page')).toBe('1');
    expect(lastQuery().get('pageSize')).toBe('25');
    expect(lastQuery().get('status')).toBeNull();
    expect(store.listStatus).toBe('ready');
    expect(store.items).toHaveLength(1);
    expect(store.total).toBe(1);
  });

  // ── URL → φίλτρα ────────────────────────────────────────────

  it('παίρνει τα φίλτρα από το URL — ο σύνδεσμος /triage?status=NEEDS_REVIEW του dashboard δουλεύει', async () => {
    stubFetch();
    const store = useTriageStore();

    store.applyRouteQuery({ status: 'NEEDS_REVIEW' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(store.filters.status).toBe('NEEDS_REVIEW');
    expect(lastQuery().get('status')).toBe('NEEDS_REVIEW');
  });

  it('ξαναφορτώνει όταν το URL αλλάξει — το back του browser επαναφέρει την προηγούμενη προβολή', async () => {
    stubFetch();
    const store = useTriageStore();

    store.applyRouteQuery({ status: 'NEEDS_REVIEW' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    store.applyRouteQuery({ status: 'SKIPPED' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    expect(store.filters.status).toBe('SKIPPED');
    expect(lastQuery().get('status')).toBe('SKIPPED');
  });

  it('δεν ξαναφορτώνει όταν το URL δείχνει ό,τι βλέπουμε ήδη', async () => {
    stubFetch();
    const store = useTriageStore();

    store.applyRouteQuery({ status: 'NEEDS_REVIEW' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    store.applyRouteQuery({ status: 'NEEDS_REVIEW' });
    await Promise.resolve();

    expect(calls).toHaveLength(1);
  });

  it('D37 — ο λόγος ταξιδεύει ως ?reason στο api και ξαναφορτώνει όταν αλλάξει', async () => {
    stubFetch();
    const store = useTriageStore();

    store.setFilter({ reason: 'AUTO_SUBMITTED' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(lastQuery().get('reason')).toBe('AUTO_SUBMITTED');
    expect(store.routeQuery.reason).toBe('AUTO_SUBMITTED');

    store.applyRouteQuery({ reason: 'DROP_SENDER' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    expect(store.filters.reason).toBe('DROP_SENDER');
    expect(lastQuery().get('reason')).toBe('DROP_SENDER');
  });

  it('συγχρονίζει και το πεδίο αναζήτησης από το URL', () => {
    stubFetch();
    const store = useTriageStore();

    store.applyRouteQuery({ q: 'τιμολόγιο' });

    expect(store.searchInput).toBe('τιμολόγιο');
    expect(store.filters.q).toBe('τιμολόγιο');
  });

  // ── φίλτρα → URL ────────────────────────────────────────────

  it('γράφει στο URL μόνο τα φίλτρα που ισχύουν', async () => {
    stubFetch();
    const store = useTriageStore();

    expect(store.routeQuery).toEqual({});

    store.setFilter({ status: 'FAILED', decisionPath: 'FALLBACK' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(store.routeQuery).toEqual({
      status: 'FAILED',
      decisionPath: 'FALLBACK',
    });
  });

  it('το φίλτρο ημερομηνιών ζει στο URL ως σκέτη ημερομηνία', async () => {
    stubFetch();
    const store = useTriageStore();

    store.setFilter({ from: '2026-07-01', to: '2026-07-29' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(store.routeQuery.from).toBe('2026-07-01');
    expect(store.routeQuery.to).toBe('2026-07-29');
  });

  it('αλλαγή φίλτρου ξαναφέρνει τη λίστα από την πρώτη σελίδα', async () => {
    stubFetch();
    const store = useTriageStore();

    store.setPage(4);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(store.filters.page).toBe(4);

    store.setFilter({ status: 'SKIPPED' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    expect(store.filters.page).toBe(1);
    expect(lastQuery().get('page')).toBe('1');
    expect(store.routeQuery.page).toBeUndefined();
  });

  it('το reset καθαρίζει φίλτρα, αναζήτηση και URL', async () => {
    stubFetch();
    const store = useTriageStore();

    store.setFilter({ status: 'SKIPPED' });
    store.setSearch('κάτι');
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));

    store.resetFilters();
    await vi.waitFor(() =>
      expect(store.routeQuery).toEqual({}),
    );

    expect(store.filters.status).toBeNull();
    expect(store.searchInput).toBe('');
  });

  // ── debounce του ελεύθερου κειμένου ─────────────────────────

  it('δείχνει αμέσως ό,τι πληκτρολογείται αλλά δεν ρωτά το API πριν το debounce', async () => {
    vi.useFakeTimers();
    stubFetch();
    const store = useTriageStore();

    store.setSearch('τιμ');

    expect(store.searchInput).toBe('τιμ');
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(TRIAGE_SEARCH_DEBOUNCE_MS - 1);
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    expect(lastQuery().get('q')).toBe('τιμ');
  });

  it('γρήγορη πληκτρολόγηση κάνει μία μόνο κλήση, με το τελευταίο κείμενο', async () => {
    vi.useFakeTimers();
    stubFetch();
    const store = useTriageStore();

    store.setSearch('τ');
    await vi.advanceTimersByTimeAsync(100);
    store.setSearch('τιμ');
    await vi.advanceTimersByTimeAsync(100);
    store.setSearch('τιμολόγιο');
    await vi.advanceTimersByTimeAsync(TRIAGE_SEARCH_DEBOUNCE_MS);

    expect(calls).toHaveLength(1);
    expect(lastQuery().get('q')).toBe('τιμολόγιο');
    expect(store.filters.q).toBe('τιμολόγιο');
  });

  it('η αναζήτηση επιστρέφει στην πρώτη σελίδα — αλλιώς η σελίδα 4 ενός άλλου αποτελέσματος θα ήταν κενή', async () => {
    vi.useFakeTimers();
    stubFetch();
    const store = useTriageStore();

    store.setPage(4);
    await vi.advanceTimersByTimeAsync(0);

    store.setSearch('τιμολόγιο');
    await vi.advanceTimersByTimeAsync(TRIAGE_SEARCH_DEBOUNCE_MS);

    expect(store.filters.page).toBe(1);
    expect(lastQuery().get('page')).toBe('1');
  });

  // ── pagination ──────────────────────────────────────────────

  it('ζητά τη σελίδα που πάτησε ο χρήστης, με server-side pagination', async () => {
    stubFetch(() =>
      Promise.resolve(listView({ total: 120, page: 3, pageSize: 25 })),
    );
    const store = useTriageStore();

    store.setPage(3);
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(lastQuery().get('page')).toBe('3');
    expect(store.total).toBe(120);
    expect(store.totalPages).toBe(5);
  });

  it('το μέγεθος σελίδας ζει κι αυτό στο URL και ξαναρχίζει από την πρώτη σελίδα', async () => {
    stubFetch();
    const store = useTriageStore();

    store.setPage(3);
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    store.setFilter({ pageSize: 50 });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    expect(store.routeQuery.pageSize).toBe('50');
    expect(store.filters.page).toBe(1);
  });

  // ── κενό αποτέλεσμα ─────────────────────────────────────────

  it('ξεχωρίζει το "δεν υπάρχουν δεδομένα" από το "τα φίλτρα δεν έπιασαν τίποτα"', async () => {
    stubFetch(() => Promise.resolve(listView({ items: [], total: 0 })));
    const store = useTriageStore();

    await store.fetchList();

    expect(store.isEmpty).toBe(true);
    expect(store.isFiltered).toBe(false);

    store.setFilter({ status: 'FAILED' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    expect(store.isEmpty).toBe(true);
    expect(store.isFiltered).toBe(true);
  });

  // ── σφάλματα ────────────────────────────────────────────────

  it('σφάλμα δικτύου αφήνει ορατό μήνυμα αντί για σιωπηλά κενή λίστα', async () => {
    stubFetch(() => Promise.reject(new Error('fetch failed')));
    const store = useTriageStore();

    await store.fetchList();

    expect(store.listStatus).toBe('error');
    expect(store.listError).toBeTruthy();
    expect(store.items).toEqual([]);
  });

  it('το retry ξαναζητά την ίδια προβολή και καθαρίζει το σφάλμα', async () => {
    let broken = true;
    stubFetch(() =>
      broken
        ? Promise.reject(new Error('fetch failed'))
        : Promise.resolve(listView()),
    );
    const store = useTriageStore();

    store.setFilter({ status: 'FAILED' });
    await vi.waitFor(() => expect(store.listStatus).toBe('error'));

    broken = false;
    await store.fetchList();

    expect(store.listStatus).toBe('ready');
    expect(store.listError).toBeNull();
    expect(lastQuery().get('status')).toBe('FAILED');
  });

  it('στο 422 δείχνει ποια παράμετρος δεν έγινε δεκτή', async () => {
    stubFetch(() =>
      Promise.reject(
        fetchError(422, {
          statusCode: 422,
          message: 'Οι παράμετροι αναζήτησης δεν είναι έγκυρες.',
          errors: [{ param: 'status', message: 'άγνωστη τιμή "ΧΑΖΟ"' }],
        }),
      ),
    );
    const store = useTriageStore();

    await store.fetchList();

    expect(store.listStatus).toBe('error');
    expect(store.listError).toContain('status');
    expect(store.listError).toContain('άγνωστη τιμή');
  });

  it('απάντηση που ήρθε αργότερα από νεότερη δεν ξαναγράφει τη λίστα', async () => {
    const resolvers: Array<(value: MessageListView) => void> = [];
    stubFetch(
      () =>
        new Promise<MessageListView>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const store = useTriageStore();

    const first = store.fetchList();
    const second = store.fetchList();

    resolvers[1]?.(listView({ items: [listItem({ subject: 'νέο' })] }));
    await second;
    resolvers[0]?.(listView({ items: [listItem({ subject: 'παλιό' })] }));
    await first;

    expect(store.items[0]?.subject).toBe('νέο');
  });
});

describe('useTriageStore — η λεπτομέρεια', () => {
  beforeEach(() => {
    calls = [];
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('φέρνει το μήνυμα με το id του από το same-origin endpoint', async () => {
    stubFetch(() => Promise.resolve(detailView()));
    const store = useTriageStore();

    await store.loadDetail('msg-1');

    expect(calls[0]).toBe('/api/admin/messages/msg-1');
    expect(store.detailStatus).toBe('ready');
    expect(store.detail?.zohoMessageId).toBe('msg-1');
  });

  it('κωδικοποιεί id με ειδικούς χαρακτήρες', async () => {
    stubFetch(() => Promise.resolve(detailView()));
    const store = useTriageStore();

    await store.loadDetail('a/b c');

    expect(calls[0]).toBe('/api/admin/messages/a%2Fb%20c');
  });

  it('στο 404 λέει "δεν βρέθηκε" — όχι σφάλμα δικτύου', async () => {
    stubFetch(() => Promise.reject(fetchError(404, { message: 'δεν υπάρχει' })));
    const store = useTriageStore();

    await store.loadDetail('χαμένο');

    expect(store.detailStatus).toBe('not-found');
    expect(store.detail).toBeNull();
  });

  it('σε σφάλμα δικτύου δείχνει μήνυμα και ξαναδοκιμάζει το ίδιο id', async () => {
    let broken = true;
    stubFetch(() =>
      broken
        ? Promise.reject(new Error('fetch failed'))
        : Promise.resolve(detailView({ zohoMessageId: 'msg-7' })),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-7');
    expect(store.detailStatus).toBe('error');
    expect(store.detailError).toBeTruthy();

    broken = false;
    await store.retryDetail();

    expect(calls).toEqual([
      '/api/admin/messages/msg-7',
      '/api/admin/messages/msg-7',
    ]);
    expect(store.detailStatus).toBe('ready');
    expect(store.detailError).toBeNull();
  });

  it('καθαρίζει την προηγούμενη λεπτομέρεια πριν φέρει άλλη — καμία ανάμειξη μηνυμάτων', async () => {
    stubFetch((url) =>
      url.endsWith('msg-2')
        ? new Promise(() => {})
        : Promise.resolve(detailView({ zohoMessageId: 'msg-1' })),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    expect(store.detail?.zohoMessageId).toBe('msg-1');

    void store.loadDetail('msg-2');
    await Promise.resolve();

    expect(store.detailStatus).toBe('loading');
    expect(store.detail).toBeNull();
  });
});

describe('useTriageStore — οι ετικέτες τμημάτων', () => {
  beforeEach(() => {
    calls = [];
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('δίνει την ανθρώπινη ετικέτα του τμήματος από τις ρυθμίσεις', async () => {
    stubFetch(() =>
      Promise.resolve({
        values: {
          zohoDeskDepartments: [
            { key: 'support', label: 'Υποστήριξη', description: '', zohoDepartmentId: '1' },
          ],
          llmSupportConfidenceThreshold: 0.75,
        },
        version: 3,
        resolvedFrom: {},
        ready: true,
        problems: [],
      }),
    );
    const store = useTriageStore();

    await store.loadSettings();

    expect(calls[0]).toBe('/api/admin/settings');
    expect(store.departmentLabel('support')).toBe('Υποστήριξη');
    expect(store.thresholds.llmSupportConfidenceThreshold).toBe(0.75);
  });

  it('πέφτει πίσω στο key όταν οι ρυθμίσεις δεν φορτώνουν — η λεπτομέρεια δεν χαλάει γι΄ αυτό', async () => {
    stubFetch(() => Promise.reject(new Error('fetch failed')));
    const store = useTriageStore();

    await store.loadSettings();

    expect(store.departmentLabel('support')).toBe('support');
    expect(store.detailStatus).toBe('idle');
  });

  it('πέφτει πίσω στο key για τμήμα που δεν υπάρχει στις ρυθμίσεις', async () => {
    stubFetch(() =>
      Promise.resolve({
        values: { zohoDeskDepartments: [] },
        version: 1,
        resolvedFrom: {},
        ready: true,
        problems: [],
      }),
    );
    const store = useTriageStore();

    await store.loadSettings();

    expect(store.departmentLabel('άγνωστο')).toBe('άγνωστο');
  });

  it('δεν ξαναρωτά τις ρυθμίσεις σε κάθε άνοιγμα λεπτομέρειας', async () => {
    stubFetch(() =>
      Promise.resolve({
        values: { zohoDeskDepartments: [] },
        version: 1,
        resolvedFrom: {},
        ready: true,
        problems: [],
      }),
    );
    const store = useTriageStore();

    await store.loadSettings();
    await store.loadSettings();

    expect(calls).toHaveLength(1);
  });

  it('διαβάζει τις προτεραιότητες και το σκαλί λειτουργίας από τις ρυθμίσεις', async () => {
    stubFetch(() =>
      Promise.resolve({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: '',
              zohoPriority: 'High',
            },
          ],
          shadowMode: true,
          deskWritesEnabled: false,
        },
        version: 4,
        resolvedFrom: {},
        ready: true,
        problems: [],
      }),
    );
    const store = useTriageStore();

    await store.loadSettings();

    expect(store.priorities).toHaveLength(1);
    expect(store.priorities[0]?.label).toBe('Επείγον');
    expect(store.shadowMode).toBe(true);
    expect(store.deskWritesEnabled).toBe(false);
  });

  it('χωρίς ρυθμίσεις το σκαλί λειτουργίας μένει άγνωστο — «δεν ξέρω» δεν είναι «όχι» (D19)', async () => {
    stubFetch(() => Promise.reject(new Error('fetch failed')));
    const store = useTriageStore();

    await store.loadSettings();

    expect(store.shadowMode).toBeNull();
    expect(store.deskWritesEnabled).toBeNull();
    expect(store.priorities).toEqual([]);
  });
});

// ── Ενέργειες χειριστή (D33) ──────────────────────────────────────

interface ActionCall {
  url: string;
  options?: { method?: string; body?: unknown };
}

let actionCalls: ActionCall[] = [];

function operatorAction(
  overrides: Partial<OperatorAction> = {},
): OperatorAction {
  return {
    action: 'APPROVE',
    at: '2026-07-31T10:00:00.000Z',
    outcome: 'OK',
    ...overrides,
  };
}

function actionResponse(
  overrides: Partial<OperatorActionResponse> = {},
): OperatorActionResponse {
  const action = overrides.action ?? operatorAction();

  return {
    zohoMessageId: 'msg-1',
    status: 'TICKETED',
    decisionPath: 'OPERATOR',
    action,
    operatorActions: [action],
    ...overrides,
  };
}

/**
 * Ένα stub που ξεχωρίζει τη λεπτομέρεια από την ενέργεια: η ενέργεια πρέπει να
 * ακολουθείται από **πραγματικό** ξαναδιάβασμα της λεπτομέρειας (καμία
 * αισιόδοξη ενημέρωση — D33).
 */
function stubActionFetch(
  action: (url: string) => Promise<unknown>,
  detail: () => ProcessedMessageDetail = () => detailView(),
): void {
  vi.stubGlobal(
    '$fetch',
    vi.fn((url: string, options?: { method?: string; body?: unknown }) => {
      actionCalls.push({ url, ...(options !== undefined ? { options } : {}) });

      return options?.method === 'POST'
        ? action(url)
        : Promise.resolve(detail());
    }),
  );
}

describe('useTriageStore — οι ενέργειες χειριστή', () => {
  beforeEach(() => {
    calls = [];
    actionCalls = [];
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('το approve στέλνει POST στο endpoint της ενέργειας με το σώμα του χειριστή', async () => {
    stubActionFetch(() => Promise.resolve(actionResponse()));
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.approve({
      category: 'hosting',
      priorityKey: 'urgent',
    });

    expect(ok).toBe(true);
    expect(actionCalls[1]?.url).toBe('/api/admin/messages/msg-1/actions/approve');
    expect(actionCalls[1]?.options?.method).toBe('POST');
    expect(actionCalls[1]?.options?.body).toEqual({
      category: 'hosting',
      priorityKey: 'urgent',
    });
  });

  it('μετά από επιτυχή ενέργεια ξαναφέρνει τη λεπτομέρεια — ποτέ αισιόδοξη ενημέρωση', async () => {
    stubActionFetch(
      () => Promise.resolve(actionResponse()),
      () => detailView({ status: 'TICKETED', deskTicketId: '4711' }),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    await store.approve({});

    expect(actionCalls.map((call) => call.url)).toEqual([
      '/api/admin/messages/msg-1',
      '/api/admin/messages/msg-1/actions/approve',
      '/api/admin/messages/msg-1',
    ]);
    expect(store.detail?.status).toBe('TICKETED');
    expect(store.actionNotice?.tone).toBe('success');
    expect(store.actionNotice?.message).toContain('4711');
  });

  it('το dismiss και το rerun χτυπούν το δικό τους endpoint χωρίς σώμα', async () => {
    stubActionFetch(() => Promise.resolve(actionResponse()));
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    await store.dismiss();
    await store.rerun();

    expect(actionCalls[1]?.url).toBe('/api/admin/messages/msg-1/actions/dismiss');
    expect(actionCalls[1]?.options?.body).toBeUndefined();
    expect(actionCalls[3]?.url).toBe('/api/admin/messages/msg-1/actions/rerun');
  });

  it('rerun με outcome FAILED είναι αποτυχία, όχι επιτυχία — η ουρά δεν δέχτηκε τίποτα', async () => {
    stubActionFetch(() =>
      Promise.resolve(
        actionResponse({
          status: 'NEEDS_REVIEW',
          decisionPath: 'LLM',
          action: operatorAction({
            action: 'RERUN',
            outcome: 'FAILED',
            error: 'QUEUE_UNAVAILABLE',
          }),
        }),
      ),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.rerun();

    expect(ok).toBe(false);
    expect(store.actionNotice?.tone).toBe('error');
    expect(store.actionNotice?.message).toContain('QUEUE_UNAVAILABLE');
  });

  it('outcome PARTIAL λέει τι δεν έγινε — η ενέργεια στάθηκε, η τακτοποίηση όχι', async () => {
    stubActionFetch(() =>
      Promise.resolve(
        actionResponse({
          action: operatorAction({ outcome: 'PARTIAL', error: 'MOVE_FAILED' }),
        }),
      ),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.approve({});

    expect(ok).toBe(true);
    expect(store.actionNotice?.tone).toBe('warning');
    expect(store.actionNotice?.message).toContain('MOVE_FAILED');
  });

  it('στο 409 λέει ότι η κατάσταση άλλαξε και ξαναφέρνει τη λεπτομέρεια', async () => {
    stubActionFetch(() =>
      Promise.reject(
        fetchError(409, {
          statusCode: 409,
          message:
            'Το μήνυμα δεν είναι σε NEEDS_REVIEW αλλά σε TICKETED — η ' +
            'κατάσταση άλλαξε στο μεταξύ και η ενέργεια δεν εκτελέστηκε.',
          currentStatus: 'TICKETED',
          requiredStatus: 'NEEDS_REVIEW',
        }),
      ),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.dismiss();

    expect(ok).toBe(false);
    expect(store.actionNotice?.tone).toBe('warning');
    expect(store.actionNotice?.message).toContain('άλλαξε στο μεταξύ');
    expect(actionCalls).toHaveLength(3);
    expect(actionCalls[2]?.url).toBe('/api/admin/messages/msg-1');
  });

  it('στο 422 δείχνει την αιτία του API αυτούσια και ποια πεδία λείπουν', async () => {
    stubActionFetch(() =>
      Promise.reject(
        fetchError(422, {
          statusCode: 422,
          message:
            'Το μήνυμα δεν έχει κρίση του μοντέλου για όλα τα πεδία του ' +
            'ticket — συμπλήρωσε: category, priorityKey.',
          reason: 'CLASSIFICATION_REQUIRED',
          missing: ['category', 'priorityKey'],
        }),
      ),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.approve({});

    expect(ok).toBe(false);
    expect(store.actionNotice?.tone).toBe('error');
    expect(store.actionNotice?.message).toContain('συμπλήρωσε: category');
    expect(store.actionMissing).toEqual(['category', 'priorityKey']);
    // Τίποτα δεν άλλαξε στον server: δεν υπάρχει λόγος να ξαναδιαβαστεί.
    expect(actionCalls).toHaveLength(2);
  });

  it('στο 502 δείχνει την αιτία αυτούσια και ξαναφέρνει τη λεπτομέρεια — το ίχνος κρατά την αποτυχία', async () => {
    stubActionFetch(() =>
      Promise.reject(
        fetchError(502, {
          statusCode: 502,
          message:
            'Το Zoho Desk δεν απάντησε — δεν δημιουργήθηκε ticket και το ' +
            'μήνυμα παραμένει σε NEEDS_REVIEW.',
          reason: 'DESK_UNAVAILABLE',
        }),
      ),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const ok = await store.approve({});

    expect(ok).toBe(false);
    expect(store.actionNotice?.tone).toBe('error');
    expect(store.actionNotice?.message).toContain('Το Zoho Desk δεν απάντησε');
    expect(actionCalls).toHaveLength(3);
  });

  it('όσο τρέχει μια ενέργεια δεν ξεκινά δεύτερη — το κλείδωμα φαίνεται και στο UI', async () => {
    let release: (value: unknown) => void = () => {};
    stubActionFetch(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    const first = store.dismiss();
    await Promise.resolve();

    expect(store.actionStatus).toBe('running');
    expect(store.pendingAction).toBe('DISMISS');
    expect(await store.rerun()).toBe(false);

    release(actionResponse());
    await first;

    expect(store.actionStatus).toBe('idle');
    expect(store.pendingAction).toBeNull();
  });

  it('το άνοιγμα άλλης λεπτομέρειας σβήνει το μήνυμα της προηγούμενης ενέργειας', async () => {
    stubActionFetch(() => Promise.resolve(actionResponse()));
    const store = useTriageStore();

    await store.loadDetail('msg-1');
    await store.dismiss();
    expect(store.actionNotice).not.toBeNull();

    await store.loadDetail('msg-2');

    expect(store.actionNotice).toBeNull();
    expect(store.actionMissing).toEqual([]);
  });

  it('χωρίς φορτωμένη λεπτομέρεια καμία ενέργεια δεν φεύγει', async () => {
    stubActionFetch(() => Promise.resolve(actionResponse()));
    const store = useTriageStore();

    expect(await store.approve({})).toBe(false);
    expect(actionCalls).toHaveLength(0);
  });
});
