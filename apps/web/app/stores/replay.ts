import type {
  DecisionPath,
  ProcessedMessageStatus,
  ReplayPreviewResponse,
  ReplayResultView,
  ReplayResultsChangedFilter,
  ReplayResultsView,
  ReplayRun,
  ReplayRunListView,
  SettingControl,
  SettingsFormField,
  SettingsFormSchema,
  SettingsView,
} from '@auto-tickets/shared';
import {
  REPLAY_RESULTS_DEFAULT_PAGE_SIZE,
  REPLAY_RUN_LIST_DEFAULT_PAGE_SIZE,
} from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { dayBoundary } from '~/utils/triage-query';

/** Same-origin πάντα: το bearer μπαίνει στον Nitro proxy, όχι εδώ (D22). */
export const REPLAY_ENDPOINT = '/api/admin/replay';
const SETTINGS_ENDPOINT = '/api/admin/settings';
const SETTINGS_SCHEMA_ENDPOINT = '/api/admin/settings/schema';

/**
 * Κάθε πόσο ρωτάμε έναν ενεργό run. Πιο πυκνά από το dashboard (30s): εδώ ο
 * χειριστής κάθεται και κοιτά έναν μετρητή να προχωρά — χωρίς websocket (D22),
 * το polling **είναι** η πρόοδος.
 */
export const REPLAY_POLL_INTERVAL_MS = 3_000;

export type ReplayFormStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ReplayPreviewStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ReplayCreateStatus = 'idle' | 'creating' | 'error';
export type ReplayListStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ReplayRunDetailStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'not-found'
  | 'error';

/** Τα φίλτρα corpus όπως τα κρατά η φόρμα — κενό σημαίνει «χωρίς φίλτρο». */
export interface ReplayFormFilters {
  /** `YYYY-MM-DD` όπως το διάλεξε ο χρήστης. */
  from: string | null;
  to: string | null;
  status: ProcessedMessageStatus | null;
  decisionPath: DecisionPath | null;
  /** `null` = το hard cap του api (`REPLAY_MAX_MESSAGES`, D34). */
  limit: number | null;
}

export const REPLAY_DEFAULT_FILTERS: ReplayFormFilters = {
  from: null,
  to: null,
  status: null,
  decisionPath: null,
  limit: null,
};

/**
 * Ένα πεδίο overrides της φόρμας πειράματος — **παραγόμενο**, όπως τα πεδία
 * της φόρμας ρυθμίσεων (T44).
 *
 * `key` είναι κλειδί του `ReplayCandidateConfig` (wire contract)· ό,τι
 * περιγράφει το πεδίο —ετικέτα, βοήθεια, τύπος control, όρια— έρχεται από το
 * `SettingsFormField` της αντίστοιχης ρύθμισης. Κανένα όνομα ρύθμισης δεν
 * γράφεται στο web: μια αλλαγή στο εύρος ενός κατωφλιού φαίνεται εδώ χωρίς να
 * αλλάξει γραμμή.
 */
export interface ReplayOverrideField {
  key: string;
  label: string;
  help?: string;
  control: SettingControl;
  /** Η **τρέχουσα** τιμή της παραγωγής — placeholder, όχι προτεινόμενη τιμή. */
  current: unknown;
}

/**
 * Τα δύο κλειδιά του candidate config που δεν έχουν το όνομα της ρύθμισής
 * τους. Είναι ονόματα του **wire contract** (`ReplayCandidateConfig`), όχι
 * ρυθμίσεις — η ρύθμιση που τα επικυρώνει βρίσκεται από το ίδιο το κλειδί
 * (`schemaFieldFor`).
 *
 * Οι τρεις λίστες (τμήματα/κανόνες/προτεραιότητες) **λείπουν σκόπιμα** (T90,
 * v1): μεγάλη επιφάνεια επεξεργασίας για σπάνια χρήση.
 */
const SCALAR_OVERRIDE_KEYS = ['model', 'temperature'] as const;

/**
 * Ποιες ρυθμίσεις είναι κατώφλια εμπιστοσύνης — **από το σχήμα του κλειδιού**,
 * ποτέ από λίστα ονομάτων (ίδιος κανόνας με το `triage` store). Ένα πέμπτο
 * κατώφλι στο `SETTINGS_DEFINITION` εμφανίζεται στη φόρμα του πειράματος
 * μόνο του.
 */
function isThresholdKey(key: string): boolean {
  return key.startsWith('llm') && key.endsWith('Threshold');
}

/**
 * Το πεδίο του schema που περιγράφει ένα κλειδί του candidate config: ίδιο
 * κλειδί (τα κατώφλια), αλλιώς το **μοναδικό** πεδίο που τελειώνει σε αυτό
 * (`model` → `openRouterModel`). Αμφισημία δεν μαντεύεται: δύο υποψήφια
 * σημαίνουν «δεν ξέρω», και το πεδίο μένει έξω από τη φόρμα αντί να δείξει
 * λάθος όρια.
 */
function schemaFieldFor(
  key: string,
  fields: readonly SettingsFormField[],
): SettingsFormField | null {
  const exact = fields.filter((field) => field.key === key);
  if (exact.length === 1) {
    return exact[0] ?? null;
  }

  const suffix = key.charAt(0).toUpperCase() + key.slice(1);
  const ending = fields.filter((field) => field.key.endsWith(suffix));

  return ending.length === 1 ? ending[0] ?? null : null;
}

type Fetcher = (
  request: string,
  options?: {
    method?: string;
    body?: unknown;
    query?: Record<string, string | number>;
  },
) => Promise<unknown>;

/**
 * Το replay lab (D34, T90): φόρμα πειράματος με ορατό κόστος, ζωντανή πρόοδος
 * και ο πίνακας του τι θα άλλαζε.
 *
 * ── Τρεις κανόνες που το ορίζουν ─────────────────────────────────────
 * 1. **Καμία εκκίνηση χωρίς προεπισκόπηση.** Το `createRun` αρνείται όσο δεν
 *    υπάρχει preview με `eligible > 0`, και **κάθε** αλλαγή φίλτρου ή override
 *    ακυρώνει το preview: αλλιώς θα ξεκινούσε πείραμα του οποίου το κόστος
 *    δεν είδε ποτέ κανείς (D34).
 * 2. **Το κενό σημαίνει «όπως τώρα», όχι «μηδέν».** Ό,τι δεν όρισε ρητά ο
 *    χειριστής δεν μπαίνει καν στο σώμα — per-key, ίδια σημασιολογία με το
 *    `PUT /admin/settings` (D19).
 * 3. **Τα αποτελέσματα δεν κάνουν polling.** Όσο το run τρέχει ρωτάμε μόνο
 *    τους μετρητές του· ο πίνακας φορτώνεται όταν τον ζητήσει ο χρήστης.
 */
export const useReplayStore = defineStore('replay', () => {
  // ── Η φόρμα ───────────────────────────────────────────────────
  const schemaFields = ref<readonly SettingsFormField[]>([]);
  const currentValues = ref<Record<string, unknown>>({});
  const formStatus = ref<ReplayFormStatus>('idle');
  const formError = ref<string | null>(null);

  const filters = ref<ReplayFormFilters>({ ...REPLAY_DEFAULT_FILTERS });
  /** Μόνο ό,τι όρισε ρητά ο χειριστής — τα κενά δεν υπάρχουν εδώ. */
  const overrides = ref<Record<string, unknown>>({});

  const preview = ref<ReplayPreviewResponse | null>(null);
  const previewStatus = ref<ReplayPreviewStatus>('idle');
  const previewError = ref<string | null>(null);

  const createStatus = ref<ReplayCreateStatus>('idle');
  const createError = ref<string | null>(null);
  /** Το run που ήδη τρέχει, όπως το ονόμασε το `409` — γίνεται σύνδεσμος. */
  const conflictRunId = ref<string | null>(null);

  // ── Η λίστα ───────────────────────────────────────────────────
  const runs = ref<readonly ReplayRun[]>([]);
  const runsTotal = ref(0);
  const runsPage = ref(1);
  const runsStatus = ref<ReplayListStatus>('idle');
  const runsError = ref<string | null>(null);

  // ── Το ένα run ────────────────────────────────────────────────
  const run = ref<ReplayRun | null>(null);
  const runStatus = ref<ReplayRunDetailStatus>('idle');
  const runError = ref<string | null>(null);

  // ── Τα αποτελέσματα ───────────────────────────────────────────
  const results = ref<readonly ReplayResultView[]>([]);
  const resultsTotal = ref(0);
  const resultsPage = ref(1);
  const resultsChanged = ref<ReplayResultsChangedFilter>('true');
  const resultsStatus = ref<ReplayListStatus>('idle');
  const resultsError = ref<string | null>(null);

  const runsPageSize = REPLAY_RUN_LIST_DEFAULT_PAGE_SIZE;
  const resultsPageSize = REPLAY_RESULTS_DEFAULT_PAGE_SIZE;

  // Ούτε οι timers ούτε το «ποιου run τα αποτελέσματα» είναι state.
  let runTimer: ReturnType<typeof setInterval> | null = null;
  let runsTimer: ReturnType<typeof setInterval> | null = null;
  let resultsRunId: string | null = null;

  /**
   * Τα πεδία του πειράματος, με τη σειρά που τα διαβάζει ο χειριστής: πρώτα τι
   * μοντέλο και με πόση τυχαιότητα, μετά πόσο αυστηρά κρίνει.
   */
  const overrideFields = computed<ReplayOverrideField[]>(() => {
    const fields = schemaFields.value;

    const scalars = SCALAR_OVERRIDE_KEYS.map((key) => ({
      key: key as string,
      field: schemaFieldFor(key, fields),
    }));

    const thresholds = fields
      .filter((field) => isThresholdKey(field.key))
      .map((field) => ({ key: field.key as string, field }));

    return [...scalars, ...thresholds].flatMap(({ key, field }) =>
      field === null
        ? []
        : [
            {
              key,
              label: field.label,
              ...(field.help !== undefined ? { help: field.help } : {}),
              control: field.control,
              current: currentValues.value[field.key],
            },
          ],
    );
  });

  /** `κλειδί → ετικέτα` για ό,τι δείχνει το candidate config ενός run. */
  const overrideLabels = computed<Record<string, string>>(() =>
    Object.fromEntries(
      overrideFields.value.map((field) => [field.key, field.label]),
    ),
  );

  /**
   * Κλειδιά που το πείραμα δέχεται αλλά το schema δεν περιέγραψε. Ορατά, ποτέ
   * σιωπηλά: ένα πεδίο που λείπει από τη φόρμα είναι πληροφορία, όχι κενό.
   */
  const unmatchedOverrideKeys = computed<string[]>(() =>
    SCALAR_OVERRIDE_KEYS.filter(
      (key) => schemaFieldFor(key, schemaFields.value) === null,
    ),
  );

  /** Υπάρχει run που τρέχει τώρα; Από αυτό ζει (και πεθαίνει) το polling. */
  const hasActiveRun = computed(() =>
    runs.value.some((item) => isActive(item.status)),
  );

  const canRun = computed(
    () =>
      preview.value !== null &&
      preview.value.eligible > 0 &&
      createStatus.value !== 'creating',
  );

  // ── Η φόρμα ───────────────────────────────────────────────────

  /**
   * Τιμές και schema μαζί: το ένα δίνει τα placeholders της φόρμας, το άλλο τα
   * όρια και τις ετικέτες. Χωρίς αυτά η φόρμα δεν ξέρει τι δείχνει, οπότε η
   * αποτυχία είναι ορατή — δεν είναι στολίδι όπως στο triage.
   */
  async function loadForm(): Promise<void> {
    formStatus.value = 'loading';
    formError.value = null;

    try {
      const [view, schema] = await Promise.all([
        fetcher()(SETTINGS_ENDPOINT) as Promise<SettingsView>,
        fetcher()(SETTINGS_SCHEMA_ENDPOINT) as Promise<SettingsFormSchema>,
      ]);

      schemaFields.value = schema.fields ?? [];
      currentValues.value = { ...(view.values ?? {}) };
      formStatus.value = 'ready';
    } catch (error) {
      schemaFields.value = [];
      currentValues.value = {};
      formError.value = describeError(error);
      formStatus.value = 'error';
    }
  }

  function setFilter(patch: Partial<ReplayFormFilters>): void {
    filters.value = { ...filters.value, ...patch };
    invalidatePreview();
  }

  /**
   * Κενή τιμή σημαίνει «κληρονομείται»: το κλειδί **φεύγει** από τα overrides
   * αντί να ταξιδέψει ως `null` — το api απαντά `422` σε κενό override, και
   * σωστά (D19: ό,τι λείπει είναι η τρέχουσα τιμή).
   */
  function setOverride(key: string, value: unknown): void {
    const next = { ...overrides.value };

    if (isBlank(value)) {
      delete next[key];
    } else {
      next[key] = value;
    }

    overrides.value = next;
    invalidatePreview();
  }

  function resetForm(): void {
    filters.value = { ...REPLAY_DEFAULT_FILTERS };
    overrides.value = {};
    invalidatePreview();
  }

  /**
   * Η προεπισκόπηση αφορά **αυτό** το πείραμα. Μόλις αλλάξει οτιδήποτε, τα
   * νούμερα του κόστους δεν ισχύουν πια — και το κουμπί εκτέλεσης κλείνει.
   */
  function invalidatePreview(): void {
    preview.value = null;
    previewStatus.value = 'idle';
    previewError.value = null;
    createError.value = null;
    conflictRunId.value = null;
    createStatus.value = 'idle';
  }

  /** Το σώμα των δύο endpoints — **ίδιο** στο preview και στο create. */
  function requestBody(): {
    filters: Record<string, unknown>;
    overrides: Record<string, unknown>;
  } {
    const current = filters.value;
    const body: Record<string, unknown> = {};

    // Η σκέτη ημερομηνία ανοίγει σε πλήρη **τοπική** ημέρα — ίδιος κανόνας με
    // τη λίστα triage, αλλιώς λείπει η τελευταία μέρα του εύρους.
    if (current.from !== null && current.from !== '') {
      body.from = dayBoundary(current.from, 'start');
    }
    if (current.to !== null && current.to !== '') {
      body.to = dayBoundary(current.to, 'end');
    }
    if (current.status !== null) {
      body.status = current.status;
    }
    if (current.decisionPath !== null) {
      body.decisionPath = current.decisionPath;
    }
    if (typeof current.limit === 'number' && Number.isFinite(current.limit)) {
      body.limit = current.limit;
    }

    return { filters: body, overrides: { ...overrides.value } };
  }

  async function runPreview(): Promise<void> {
    previewStatus.value = 'loading';
    previewError.value = null;
    createError.value = null;
    conflictRunId.value = null;

    try {
      preview.value = (await fetcher()(`${REPLAY_ENDPOINT}/preview`, {
        method: 'POST',
        body: requestBody(),
      })) as ReplayPreviewResponse;
      previewStatus.value = 'ready';
    } catch (error) {
      preview.value = null;
      previewError.value = describeError(error);
      previewStatus.value = 'error';
    }
  }

  /**
   * Το id του run που ξεκίνησε, ή `null`. Δεν πετά ποτέ: η σελίδα διαβάζει το
   * αποτέλεσμα για να αποφασίσει αν θα πλοηγηθεί.
   */
  async function createRun(): Promise<string | null> {
    // Ο δεύτερος έλεγχος του «κόστος πρώτα» — ο πρώτος είναι το κλειστό
    // κουμπί. Ένα store που ξεκινά run χωρίς preview θα έκανε το κουμπί
    // διακόσμηση.
    if (!canRun.value) {
      return null;
    }

    createStatus.value = 'creating';
    createError.value = null;
    conflictRunId.value = null;

    try {
      const created = (await fetcher()(REPLAY_ENDPOINT, {
        method: 'POST',
        body: requestBody(),
      })) as ReplayRun;

      run.value = created;
      createStatus.value = 'idle';
      // Η προεπισκόπηση ξοδεύτηκε: το ίδιο πείραμα δεν ξεκινά δεύτερη φορά με
      // ένα ακόμη κλικ.
      preview.value = null;
      previewStatus.value = 'idle';

      return created.id;
    } catch (error) {
      applyCreateError(error);
      createStatus.value = 'error';
      return null;
    }
  }

  function applyCreateError(error: unknown): void {
    const body = (error as { data?: unknown } | null)?.data as
      | { message?: unknown; activeRunId?: unknown }
      | undefined;

    if (statusCodeOf(error) === 409 && typeof body?.activeRunId === 'string') {
      conflictRunId.value = body.activeRunId;
    }

    createError.value = describeError(error);
  }

  // ── Η λίστα ───────────────────────────────────────────────────

  async function loadRuns(page = runsPage.value): Promise<void> {
    runsPage.value = page;
    runsStatus.value = 'loading';

    try {
      const view = (await fetcher()(REPLAY_ENDPOINT, {
        query: { page, pageSize: runsPageSize },
      })) as ReplayRunListView;

      runs.value = view.items ?? [];
      runsTotal.value = view.total ?? 0;
      runsError.value = null;
      runsStatus.value = 'ready';
    } catch (error) {
      runsError.value = describeError(error);
      runsStatus.value = 'error';
    }
  }

  /** Πόλλινγκ της λίστας **μόνο** όσο κάτι τρέχει — αλλιώς είναι θόρυβος. */
  function startRunsPolling(): void {
    if (runsTimer !== null) {
      return;
    }

    runsTimer = setInterval(() => {
      void loadRuns().then(() => {
        if (!hasActiveRun.value) {
          stopRunsPolling();
        }
      });
    }, REPLAY_POLL_INTERVAL_MS);
  }

  function stopRunsPolling(): void {
    if (runsTimer !== null) {
      clearInterval(runsTimer);
      runsTimer = null;
    }
  }

  // ── Το ένα run ────────────────────────────────────────────────

  async function loadRun(id: string): Promise<void> {
    runStatus.value = runStatus.value === 'ready' ? 'ready' : 'loading';

    try {
      run.value = (await fetcher()(
        `${REPLAY_ENDPOINT}/${encodeURIComponent(id)}`,
      )) as ReplayRun;
      runError.value = null;
      runStatus.value = 'ready';
    } catch (error) {
      if (statusCodeOf(error) === 404) {
        run.value = null;
        runStatus.value = 'not-found';
        return;
      }

      runError.value = describeError(error);
      runStatus.value = 'error';
    }
  }

  /**
   * Η πρόοδος ενός run: ρωτάμε τους μετρητές του μέχρι να τελειώσει. **Ποτέ τα
   * αποτελέσματα** (D34/T90) — μια λίστα 500 γραμμών κάθε τρία δευτερόλεπτα
   * είναι κόστος χωρίς πληροφορία, αφού ο πίνακας φορτώνεται όταν ανοίξει.
   */
  function startRunPolling(id: string): void {
    stopRunPolling();

    const tick = async (): Promise<void> => {
      await loadRun(id);

      // `DONE`/`FAILED` είναι τελικές: ένα run δεν ξαναζωντανεύει, οπότε κάθε
      // επόμενο αίτημα θα έφερνε ακριβώς το ίδιο σώμα.
      if (run.value !== null && !isActive(run.value.status)) {
        stopRunPolling();
      }
      if (runStatus.value === 'not-found') {
        stopRunPolling();
      }
    };

    runTimer = setInterval(() => void tick(), REPLAY_POLL_INTERVAL_MS);
    void tick();
  }

  function stopRunPolling(): void {
    if (runTimer !== null) {
      clearInterval(runTimer);
      runTimer = null;
    }
  }

  // ── Τα αποτελέσματα ───────────────────────────────────────────

  async function loadResults(id: string): Promise<void> {
    resultsRunId = id;
    resultsStatus.value = 'loading';

    try {
      const view = (await fetcher()(
        `${REPLAY_ENDPOINT}/${encodeURIComponent(id)}/results`,
        {
          query: {
            changed: resultsChanged.value,
            page: resultsPage.value,
            pageSize: resultsPageSize,
          },
        },
      )) as ReplayResultsView;

      results.value = view.items ?? [];
      resultsTotal.value = view.total ?? 0;
      resultsError.value = null;
      resultsStatus.value = 'ready';
    } catch (error) {
      // Ο πίνακας κρατά ό,τι έδειχνε: ένα άδειασμα θα διαβαζόταν ως «καμία
      // αλλαγή», που είναι άλλη πληροφορία από «δεν φορτώσαμε».
      resultsError.value = describeError(error);
      resultsStatus.value = 'error';
    }
  }

  async function setResultsPage(page: number): Promise<void> {
    resultsPage.value = page;
    if (resultsRunId !== null) {
      await loadResults(resultsRunId);
    }
  }

  /** Άλλο φίλτρο, άλλο σύνολο: η σελιδοποίηση ξαναρχίζει από την αρχή. */
  async function setResultsChanged(
    value: ReplayResultsChangedFilter,
  ): Promise<void> {
    resultsChanged.value = value;
    resultsPage.value = 1;
    if (resultsRunId !== null) {
      await loadResults(resultsRunId);
    }
  }

  return {
    schemaFields,
    currentValues,
    formStatus,
    formError,
    filters,
    overrides,
    overrideFields,
    overrideLabels,
    unmatchedOverrideKeys,
    preview,
    previewStatus,
    previewError,
    createStatus,
    createError,
    conflictRunId,
    canRun,
    runs,
    runsTotal,
    runsPage,
    runsPageSize,
    runsStatus,
    runsError,
    hasActiveRun,
    run,
    runStatus,
    runError,
    results,
    resultsTotal,
    resultsPage,
    resultsPageSize,
    resultsChanged,
    resultsStatus,
    resultsError,
    loadForm,
    setFilter,
    setOverride,
    resetForm,
    runPreview,
    createRun,
    loadRuns,
    startRunsPolling,
    stopRunsPolling,
    loadRun,
    startRunPolling,
    stopRunPolling,
    loadResults,
    setResultsPage,
    setResultsChanged,
  };
});

/** `PENDING`/`RUNNING` — ό,τι έχει λόγο να ξαναρωτηθεί. */
function isActive(status: ReplayRun['status']): boolean {
  return status === 'PENDING' || status === 'RUNNING';
}

/** Κενό = «όπως τώρα». Το `0` **δεν** είναι κενό: είναι θερμοκρασία 0 (D27). */
function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === 'string') {
    return value.trim() === '';
  }
  return typeof value === 'number' && Number.isNaN(value);
}

/**
 * Ο Nuxt εγκαθιστά το `$fetch` στο `globalThis`. Διαβάζεται τη στιγμή της
 * κλήσης —όχι σε import time— ώστε το store να μένει απλή μονάδα που τα tests
 * τροφοδοτούν με `vi.stubGlobal` (ίδιο μοτίβο με τα υπόλοιπα stores).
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
    candidate?.statusCode ??
    candidate?.status ??
    candidate?.response?.status ??
    null
  );
}

/**
 * Το `422` του replay ονομάζει **ποια** παράμετρος δεν έγινε δεκτή, με
 * ελληνικό μήνυμα ανά πεδίο (T89). Το πετάμε και δείχνουμε «κάτι πήγε στραβά»
 * μόνο αν δεν υπάρχει τίποτα καλύτερο.
 */
function describeError(error: unknown): string {
  const body = (error as { data?: unknown } | null)?.data as
    | { message?: unknown; errors?: unknown }
    | undefined;

  const message =
    typeof body?.message === 'string' && body.message !== ''
      ? body.message
      : null;

  const details = Array.isArray(body?.errors)
    ? (body.errors as { param?: unknown; message?: unknown }[])
        .filter(
          (entry) =>
            typeof entry.param === 'string' && typeof entry.message === 'string',
        )
        .map((entry) => `${String(entry.param)}: ${String(entry.message)}`)
    : [];

  if (message !== null && details.length > 0) {
    return `${message} — ${details.join(' · ')}`;
  }
  if (details.length > 0) {
    return details.join(' · ');
  }
  if (message !== null) {
    return message;
  }

  const code = statusCodeOf(error);
  if (code !== null) {
    return `το api απάντησε ${code}`;
  }

  return error instanceof Error ? error.message : 'άγνωστο σφάλμα';
}
