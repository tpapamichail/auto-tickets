import type {
  AdminQueryErrorBody,
  DepartmentMapping,
  MessageListView,
  ProcessedMessageDetail,
  ProcessedMessageListItem,
  SettingsView,
} from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import {
  buildMessagesUrl,
  hasActiveFilters,
  MESSAGES_ENDPOINT,
  parseTriageQuery,
  toRouteQuery,
  TRIAGE_DEFAULT_FILTERS,
  type RouteQuery,
  type TriageFilters,
} from '~/utils/triage-query';

/**
 * Πόσο περιμένουμε μετά το τελευταίο πλήκτρο. Αρκετά ώστε μια λέξη να μη
 * γίνει έξι αιτήματα, αρκετά λίγο ώστε το αποτέλεσμα να μοιάζει άμεσο.
 */
export const TRIAGE_SEARCH_DEBOUNCE_MS = 300;

const SETTINGS_ENDPOINT = '/api/admin/settings';

export type ListStatus = 'idle' | 'loading' | 'ready' | 'error';
export type DetailStatus = 'idle' | 'loading' | 'ready' | 'not-found' | 'error';

type Fetcher = (request: string) => Promise<unknown>;

/**
 * Η εξερεύνηση του triage (T47) — **read-only**: φίλτρα, σελιδοποίηση και μία
 * λεπτομέρεια τη φορά. Καμία ενέργεια πάνω σε μήνυμα (D23).
 *
 * **Πηγή αλήθειας είναι το store, καθρέφτης το URL.** Κάθε αλλαγή φίλτρου
 * γράφεται εδώ και ξαναφέρνει τη λίστα· η σελίδα αντιγράφει το `routeQuery`
 * στο URL. Η αντίστροφη κατεύθυνση (`applyRouteQuery`) χρειάζεται για τα δύο
 * σημεία όπου το URL προηγείται: το άνοιγμα ενός συνδέσμου
 * `/triage?status=NEEDS_REVIEW` και το back/forward του browser. Γι' αυτό
 * ξαναφέρνει τη λίστα **μόνο** όταν το URL λέει κάτι διαφορετικό από ό,τι
 * βλέπουμε — αλλιώς κάθε γράψιμο στο URL θα γύριζε πίσω ως δεύτερο αίτημα.
 */
export const useTriageStore = defineStore('triage', () => {
  const filters = ref<TriageFilters>({ ...TRIAGE_DEFAULT_FILTERS });
  /** Ό,τι πληκτρολογείται **τώρα** — το `filters.q` το ακολουθεί με debounce. */
  const searchInput = ref('');
  const items = ref<readonly ProcessedMessageListItem[]>([]);
  const total = ref(0);
  const listStatus = ref<ListStatus>('idle');
  const listError = ref<string | null>(null);

  const detail = ref<ProcessedMessageDetail | null>(null);
  const detailStatus = ref<DetailStatus>('idle');
  const detailError = ref<string | null>(null);

  const departments = ref<readonly DepartmentMapping[]>([]);
  const thresholds = ref<Record<string, number>>({});

  /** Τι πρέπει να γράφει το URL για ό,τι βλέπουμε. */
  const routeQuery = computed(() => toRouteQuery(filters.value));

  const totalPages = computed(() =>
    Math.max(1, Math.ceil(total.value / filters.value.pageSize)),
  );

  const isFiltered = computed(() => hasActiveFilters(filters.value));

  /** Κενό **αποτέλεσμα**, όχι κενή αρχική κατάσταση. */
  const isEmpty = computed(
    () => listStatus.value === 'ready' && items.value.length === 0,
  );

  // Ούτε ο timer ούτε ο μετρητής αιτημάτων είναι state: δεν επιστρέφονται.
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let listRequestId = 0;
  let detailRequestId = 0;
  let lastDetailId: string | null = null;
  let settingsLoaded = false;

  /**
   * URL → φίλτρα. Ξαναφέρνει τη λίστα μόνο όταν κάτι όντως άλλαξε (ή όταν δεν
   * έχει φορτώσει ποτέ), ώστε ο κύκλος store → URL → store να κλείνει.
   */
  function applyRouteQuery(query: RouteQuery): void {
    const next = parseTriageQuery(query);

    if (listStatus.value !== 'idle' && sameFilters(next, filters.value)) {
      return;
    }

    filters.value = next;
    searchInput.value = next.q;
    cancelPendingSearch();
    void fetchList();
  }

  async function fetchList(): Promise<void> {
    const requestId = ++listRequestId;
    const url = buildMessagesUrl(filters.value);

    listStatus.value = 'loading';

    try {
      const view = (await fetcher()(url)) as MessageListView;

      // Αργοπορημένη απάντηση παλιότερου φίλτρου δεν ξαναγράφει τη λίστα: ο
      // χρήστης θα έβλεπε αποτελέσματα που δεν ζήτησε, με φίλτρα που φαίνονται
      // ενεργά.
      if (requestId !== listRequestId) {
        return;
      }

      items.value = view.items ?? [];
      total.value = view.total ?? 0;
      listError.value = null;
      listStatus.value = 'ready';
    } catch (error) {
      if (requestId !== listRequestId) {
        return;
      }

      items.value = [];
      total.value = 0;
      listError.value = describeListError(error);
      listStatus.value = 'error';
    }
  }

  /** Κάθε αλλαγή φίλτρου ξαναρχίζει από την πρώτη σελίδα. */
  function setFilter(patch: Partial<TriageFilters>): void {
    filters.value = { ...filters.value, ...patch, page: 1 };

    if (patch.q !== undefined) {
      searchInput.value = patch.q;
      cancelPendingSearch();
    }

    void fetchList();
  }

  /**
   * Το κείμενο φαίνεται αμέσως, το αίτημα φεύγει μόλις σταματήσει η
   * πληκτρολόγηση — μία κλήση ανά λέξη, όχι μία ανά πλήκτρο.
   */
  function setSearch(value: string): void {
    searchInput.value = value;
    cancelPendingSearch();

    searchTimer = setTimeout(() => {
      searchTimer = null;
      setFilter({ q: value.trim() });
    }, TRIAGE_SEARCH_DEBOUNCE_MS);
  }

  function setPage(page: number): void {
    filters.value = { ...filters.value, page };
    void fetchList();
  }

  function resetFilters(): void {
    cancelPendingSearch();
    searchInput.value = '';
    filters.value = { ...TRIAGE_DEFAULT_FILTERS };
    void fetchList();
  }

  function cancelPendingSearch(): void {
    if (searchTimer !== null) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  }

  // ── Λεπτομέρεια ───────────────────────────────────────────────

  async function loadDetail(id: string): Promise<void> {
    const requestId = ++detailRequestId;
    lastDetailId = id;

    // Καθαρίζει **πριν** το αίτημα: μισό δευτερόλεπτο με το προηγούμενο
    // μήνυμα στην οθόνη και νέο id στο URL είναι λάθος πληροφορία.
    detail.value = null;
    detailError.value = null;
    detailStatus.value = 'loading';

    try {
      const view = (await fetcher()(
        `${MESSAGES_ENDPOINT}/${encodeURIComponent(id)}`,
      )) as ProcessedMessageDetail;

      if (requestId !== detailRequestId) {
        return;
      }

      detail.value = view;
      detailStatus.value = 'ready';
    } catch (error) {
      if (requestId !== detailRequestId) {
        return;
      }

      if (statusCodeOf(error) === 404) {
        detailStatus.value = 'not-found';
        return;
      }

      detailError.value = describeError(error);
      detailStatus.value = 'error';
    }
  }

  async function retryDetail(): Promise<void> {
    if (lastDetailId !== null) {
      await loadDetail(lastDetailId);
    }
  }

  // ── Ρυθμίσεις (lazy, μη κρίσιμες) ─────────────────────────────

  /**
   * Οι ρυθμίσεις δίνουν τις **ετικέτες** των τμημάτων και τα κατώφλια
   * εμπιστοσύνης. Είναι στολίδι, όχι δεδομένο: αν το αίτημα αποτύχει, η
   * λεπτομέρεια δείχνει το key του τμήματος και το confidence χωρίς σύγκριση —
   * ποτέ σφάλμα στη σελίδα.
   */
  async function loadSettings(): Promise<void> {
    if (settingsLoaded) {
      return;
    }
    settingsLoaded = true;

    try {
      const view = (await fetcher()(SETTINGS_ENDPOINT)) as SettingsView;
      const values = view.values ?? {};

      const mappings = values.zohoDeskDepartments;
      departments.value = Array.isArray(mappings)
        ? (mappings as DepartmentMapping[])
        : [];

      thresholds.value = Object.fromEntries(
        Object.entries(values).filter(
          (entry): entry is [string, number] =>
            entry[0].startsWith('llm') &&
            entry[0].endsWith('Threshold') &&
            typeof entry[1] === 'number',
        ),
      );
    } catch {
      departments.value = [];
      thresholds.value = {};
    }
  }

  function departmentLabel(key: string): string {
    return departments.value.find((d) => d.key === key)?.label ?? key;
  }

  return {
    filters,
    searchInput,
    items,
    total,
    listStatus,
    listError,
    detail,
    detailStatus,
    detailError,
    departments,
    thresholds,
    routeQuery,
    totalPages,
    isFiltered,
    isEmpty,
    applyRouteQuery,
    fetchList,
    setFilter,
    setSearch,
    setPage,
    resetFilters,
    loadDetail,
    retryDetail,
    loadSettings,
    departmentLabel,
  };
});

function sameFilters(a: TriageFilters, b: TriageFilters): boolean {
  return (
    a.status === b.status &&
    a.decisionPath === b.decisionPath &&
    a.q === b.q &&
    a.from === b.from &&
    a.to === b.to &&
    a.page === b.page &&
    a.pageSize === b.pageSize
  );
}

/**
 * Ο Nuxt εγκαθιστά το `$fetch` στο `globalThis`. Διαβάζεται τη στιγμή της
 * κλήσης —όχι σε import time— ώστε το store να μένει απλή μονάδα που τα tests
 * τροφοδοτούν με `vi.stubGlobal` (ίδιο μοτίβο με το `health` store).
 */
function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}

function statusCodeOf(error: unknown): number | null {
  const candidate = error as
    | { statusCode?: number; status?: number; response?: { status?: number } }
    | null
    | undefined;

  return (
    candidate?.statusCode ?? candidate?.status ?? candidate?.response?.status ?? null
  );
}

/**
 * Το `422` του read-model ονομάζει **ποια** παράμετρος δεν έγινε δεκτή — αυτό
 * ακριβώς χρειάζεται ο χειριστής που έφτασε εδώ με χειρόγραφο URL.
 */
function describeListError(error: unknown): string {
  const body = (error as { data?: unknown } | null)?.data as
    | AdminQueryErrorBody
    | undefined;

  if (statusCodeOf(error) === 422 && Array.isArray(body?.errors)) {
    const details = body.errors
      .map((entry) => `${entry.param}: ${entry.message}`)
      .join(' · ');

    return `Τα φίλτρα δεν έγιναν δεκτά — ${details}`;
  }

  return `Η λίστα δεν φορτώθηκε: ${describeError(error)}`;
}

function describeError(error: unknown): string {
  const body = (error as { data?: unknown } | null)?.data as
    | { message?: unknown }
    | undefined;

  if (typeof body?.message === 'string' && body.message !== '') {
    return body.message;
  }

  const code = statusCodeOf(error);
  if (code !== null) {
    return `το api απάντησε ${code}`;
  }

  return error instanceof Error ? error.message : 'άγνωστο σφάλμα';
}
