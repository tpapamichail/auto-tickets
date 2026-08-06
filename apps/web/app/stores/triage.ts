import type {
  AdminQueryErrorBody,
  ApproveActionRequest,
  DepartmentMapping,
  MessageListView,
  OperatorActionBlockedBody,
  OperatorActionField,
  OperatorActionResponse,
  OperatorActionType,
  PriorityMapping,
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

/** Τρέχει ενέργεια χειριστή αυτή τη στιγμή; (D33) */
export type ActionStatus = 'idle' | 'running';

/**
 * Το ένα μήνυμα που βλέπει ο χειριστής μετά από ενέργεια. **Τρεις τόνοι, όχι
 * δύο**: ένα `PARTIAL` δεν είναι ούτε επιτυχία ούτε αποτυχία, και το να
 * στρογγυλευόταν προς οποιοδήποτε από τα δύο θα έλεγε ψέματα.
 */
export interface ActionNotice {
  tone: 'success' | 'warning' | 'error';
  message: string;
}

type Fetcher = (
  request: string,
  options?: { method?: string; body?: unknown },
) => Promise<unknown>;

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
  const priorities = ref<readonly PriorityMapping[]>([]);
  const thresholds = ref<Record<string, number>>({});

  /**
   * Το σκαλί λειτουργίας (D29) **όπως ισχύει τώρα** — όχι όπως ίσχυε όταν
   * έτρεξε το μήνυμα (αυτό ζει στο ίδιο το document). `null` σημαίνει
   * «άγνωστο»: οι ρυθμίσεις δεν φόρτωσαν, και το UI δεν απενεργοποιεί τίποτα
   * γι' αυτό — «δεν ξέρω» δεν είναι «όχι» (D19), και ο guard ζει στο API.
   */
  const shadowMode = ref<boolean | null>(null);
  const deskWritesEnabled = ref<boolean | null>(null);

  const actionStatus = ref<ActionStatus>('idle');
  const pendingAction = ref<OperatorActionType | null>(null);
  const actionNotice = ref<ActionNotice | null>(null);
  /** Ποια πεδία ζήτησε το `422` — ο διάλογος τα σημαδεύει (D33). */
  const actionMissing = ref<readonly OperatorActionField[]>([]);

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

    // Άλλο μήνυμα, άλλη ιστορία: το μήνυμα της προηγούμενης ενέργειας δεν έχει
    // καμία δουλειά πάνω από τη λεπτομέρεια ενός άλλου email.
    if (id !== lastDetailId) {
      clearActionNotice();
    }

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

  // ── Ενέργειες χειριστή (D33) ──────────────────────────────────

  function clearActionNotice(): void {
    actionNotice.value = null;
    actionMissing.value = [];
  }

  /**
   * Το approve — το `NEEDS_REVIEW` γίνεται ticket. Στο σώμα φεύγει **μόνο** ό,τι
   * όρισε ο χειριστής: το zod του api είναι `strict()` και ένα άγνωστο κλειδί
   * απαντά `400`.
   */
  async function approve(request: ApproveActionRequest): Promise<boolean> {
    return runAction('APPROVE', 'approve', request);
  }

  async function dismiss(): Promise<boolean> {
    return runAction('DISMISS', 'dismiss');
  }

  async function rerun(): Promise<boolean> {
    return runAction('RERUN', 'rerun');
  }

  /**
   * Ο κοινός κορμός των τριών. Δύο κανόνες τον ορίζουν:
   *
   * - **Καμία αισιόδοξη ενημέρωση** (D33): το status δεν αλλάζει από την
   *   απάντηση της ενέργειας αλλά από ξαναδιάβασμα της λεπτομέρειας. Ένα
   *   λανθασμένο «έγινε ticket» είναι ακριβώς το ψέμα που το έργο απαγορεύει.
   * - **Επιτυχία HTTP δεν σημαίνει επιτυχία ενέργειας**: το `200` με
   *   `outcome: 'FAILED'` (π.χ. ουρά που δεν δέχτηκε το rerun) διαβάζεται ως
   *   αποτυχία, όχι ως πράσινο μήνυμα.
   */
  async function runAction(
    action: OperatorActionType,
    path: string,
    body?: ApproveActionRequest,
  ): Promise<boolean> {
    const id = lastDetailId;

    // Το δεύτερο κλικ δεν στέλνει δεύτερο αίτημα: το api θα απαντούσε `409`,
    // αλλά ο χειριστής δεν έχει λόγο να δει σφάλμα για κάτι που ήδη τρέχει.
    if (id === null || actionStatus.value === 'running') {
      return false;
    }

    actionStatus.value = 'running';
    pendingAction.value = action;
    clearActionNotice();

    try {
      const response = (await fetcher()(
        `${MESSAGES_ENDPOINT}/${encodeURIComponent(id)}/actions/${path}`,
        { method: 'POST', ...(body !== undefined ? { body } : {}) },
      )) as OperatorActionResponse;

      await loadDetail(id);

      return applyOutcome(action, response);
    } catch (error) {
      await applyActionError(action, id, error);
      return false;
    } finally {
      actionStatus.value = 'idle';
      pendingAction.value = null;
    }
  }

  function applyOutcome(
    action: OperatorActionType,
    response: OperatorActionResponse,
  ): boolean {
    const outcome = response.action?.outcome;
    const code = response.action?.error;

    if (outcome === 'FAILED') {
      actionNotice.value = {
        tone: 'error',
        message: `${FAILED_ACTION[action]} (${code ?? 'χωρίς κωδικό'}).`,
      };
      return false;
    }

    if (outcome === 'PARTIAL') {
      actionNotice.value = {
        tone: 'warning',
        message:
          `${DONE_ACTION[action]} Κάτι όμως δεν ολοκληρώθηκε ` +
          `(${code ?? 'χωρίς κωδικό'}) — δες το ίχνος ενεργειών παρακάτω.`,
      };
      return true;
    }

    actionNotice.value = { tone: 'success', message: successMessage(action) };
    return true;
  }

  /**
   * Το ticket id δεν έρχεται με την απάντηση της ενέργειας: διαβάζεται από τη
   * φρέσκια λεπτομέρεια. Όταν λείπει, το μήνυμα δεν το εφευρίσκει.
   */
  function successMessage(action: OperatorActionType): string {
    const ticketId = detail.value?.deskTicketId;

    if (action === 'APPROVE' && typeof ticketId === 'string') {
      return `${DONE_ACTION.APPROVE} Ticket #${ticketId}.`;
    }

    return DONE_ACTION[action];
  }

  /**
   * Οι τρεις απαντήσεις που το api γράφτηκε για να διαβαστούν (T81/T82):
   *
   * - `409` — **δεν φταίει ο χρήστης**: η κατάσταση άλλαξε στο μεταξύ. Το
   *   μήνυμα είναι προειδοποίηση και η λεπτομέρεια ξαναδιαβάζεται, ώστε η
   *   οθόνη να δείχνει την πραγματικότητα.
   * - `422` — η αιτία αυτούσια, μαζί με τα πεδία που ζητά ο διάλογος. Τίποτα
   *   δεν άλλαξε στον server: κανένα ξαναδιάβασμα.
   * - `502` — η αιτία αυτούσια, και ξαναδιάβασμα: η μετάβαση αναιρέθηκε αλλά
   *   το ίχνος κρατά την αποτυχία.
   */
  async function applyActionError(
    action: OperatorActionType,
    id: string,
    error: unknown,
  ): Promise<void> {
    const code = statusCodeOf(error);
    const body = (error as { data?: unknown } | null)?.data as
      | { message?: unknown; missing?: unknown }
      | undefined;
    const message =
      typeof body?.message === 'string' && body.message !== ''
        ? body.message
        : null;

    if (code === 409) {
      await loadDetail(id);
      actionNotice.value = {
        tone: 'warning',
        message:
          message ??
          'Η κατάσταση του μηνύματος άλλαξε στο μεταξύ — η ενέργεια δεν ' +
            'εκτελέστηκε.',
      };
      return;
    }

    if (code === 422) {
      const blocked = body as OperatorActionBlockedBody | undefined;
      actionNotice.value = {
        tone: 'error',
        message: message ?? `${FAILED_ACTION[action]}.`,
      };
      actionMissing.value = Array.isArray(blocked?.missing)
        ? blocked.missing
        : [];
      return;
    }

    if (code === 502) {
      await loadDetail(id);
      actionNotice.value = {
        tone: 'error',
        message: message ?? `${FAILED_ACTION[action]}.`,
      };
      return;
    }

    actionNotice.value = {
      tone: 'error',
      message: `${FAILED_ACTION[action]}: ${describeError(error)}`,
    };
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

      const priorityMappings = values.zohoDeskPriorities;
      priorities.value = Array.isArray(priorityMappings)
        ? (priorityMappings as PriorityMapping[])
        : [];

      shadowMode.value = asBoolean(values.shadowMode);
      deskWritesEnabled.value = asBoolean(values.deskWritesEnabled);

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
      priorities.value = [];
      thresholds.value = {};
      shadowMode.value = null;
      deskWritesEnabled.value = null;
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
    priorities,
    thresholds,
    shadowMode,
    deskWritesEnabled,
    actionStatus,
    pendingAction,
    actionNotice,
    actionMissing,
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
    approve,
    dismiss,
    rerun,
    clearActionNotice,
  };
});

/** Τι λέμε όταν η ενέργεια πέτυχε — μία γραφή, ίδια γλώσσα παντού. */
const DONE_ACTION: Record<OperatorActionType, string> = {
  APPROVE: 'Το ticket δημιουργήθηκε.',
  DISMISS: 'Το μήνυμα απορρίφθηκε και τακτοποιήθηκε στο Zoho Mail.',
  RERUN: 'Το μήνυμα μπήκε ξανά στην ουρά — η pipeline θα το ξαναπεράσει.',
};

/** Και τι λέμε όταν δεν πέτυχε. Ποτέ «κάτι πήγε στραβά». */
const FAILED_ACTION: Record<OperatorActionType, string> = {
  APPROVE: 'Το ticket δεν δημιουργήθηκε',
  DISMISS: 'Το μήνυμα δεν απορρίφθηκε',
  RERUN: 'Το μήνυμα δεν μπήκε ξανά στην ουρά',
};

/** `null` σημαίνει «άγνωστο» — ποτέ `false` από απουσία τιμής (D19). */
function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function sameFilters(a: TriageFilters, b: TriageFilters): boolean {
  return (
    a.status === b.status &&
    a.decisionPath === b.decisionPath &&
    a.reason === b.reason &&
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
