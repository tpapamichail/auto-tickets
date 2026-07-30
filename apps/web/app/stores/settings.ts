import type {
  ReadinessProblem,
  SettingKey,
  SettingSource,
  SettingsFormField,
  SettingsFormSchema,
  SettingsUnprocessableBody,
  SettingsValidationErrorBody,
  SettingsView,
} from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { useHealthStore } from '~/stores/health';

const SETTINGS_ENDPOINT = '/api/admin/settings';
const SETTINGS_SCHEMA_ENDPOINT = '/api/admin/settings/schema';

export type SettingsStatus = 'idle' | 'loading' | 'ready' | 'error';
export type SettingsSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

type Fetcher = (
  request: string,
  options?: { method?: string; body?: unknown },
) => Promise<unknown>;

/** Σφάλματα που βρήκαν πεδίο, και σφάλματα που δεν βρήκαν. */
interface SplitErrors {
  mapped: Record<string, string[]>;
  orphans: string[];
}

/**
 * Η φόρμα ρυθμίσεων (T44) — ο λόγος ύπαρξης του admin API (D18).
 *
 * ── Δύο αντίγραφα των τιμών, όχι ένα ─────────────────────────────────
 * Το `saved` είναι ό,τι λέει ο server· το `draft` ό,τι βλέπει ο χρήστης. Η
 * διαφορά τους **είναι** η αλλαγή: από αυτήν βγαίνει το `changedKeys`, και από
 * το `changedKeys` το σώμα του PUT. Ένα μόνο αντικείμενο θα σήμαινε ή ότι
 * στέλνουμε τα πάντα σε κάθε αποθήκευση (που το D19 απαγορεύει ρητά: το
 * validation του api είναι **ανά κλειδί**, και ένα πλήρες PUT θα «άγγιζε» ό,τι
 * δεν άλλαξε ο χρήστης) ή ότι κρατάμε ξεχωριστά «dirty» σημαιάκια που
 * αποκλίνουν από την πραγματικότητα.
 *
 * ── Τα σφάλματα ζουν πάνω στα πεδία ──────────────────────────────────
 * Το api λέει **ποια** ρύθμιση φταίει, με ελληνικό μήνυμα (`400` ανά πεδίο,
 * `422` ανά `ReadinessProblem`). Ένα generic toast «κάτι πήγε στραβά» πάνω σε
 * φόρμα τριάντα πεδίων πετά ακριβώς την πληροφορία που το api μπήκε στον κόπο
 * να παράγει. Γενικό μένει μόνο ό,τι δεν δείχνει σε πεδίο: `409`, δίκτυο,
 * σφάλματα στο ίδιο το σώμα του αιτήματος.
 */
export const useSettingsStore = defineStore('settings', () => {
  const schema = ref<SettingsFormSchema | null>(null);
  /** Ό,τι λέει ο server. */
  const saved = ref<Record<string, unknown>>({});
  /** Ό,τι βλέπει η φόρμα. */
  const draft = ref<Record<string, unknown>>({});
  const version = ref(0);
  const resolvedFrom = ref<Record<string, SettingSource>>({});
  const ready = ref(false);
  const problems = ref<readonly ReadinessProblem[]>([]);
  const fieldErrors = ref<Record<string, string[]>>({});

  const status = ref<SettingsStatus>('idle');
  const loadError = ref<string | null>(null);
  const saveStatus = ref<SettingsSaveStatus>('idle');
  const saveError = ref<string | null>(null);

  const groups = computed(() => schema.value?.groups ?? []);
  const fields = computed(() => schema.value?.fields ?? []);

  /** Τα πεδία μιας ομάδας, με τη σειρά που τα δίνει το schema. */
  function fieldsOf(group: string): SettingsFormField[] {
    return fields.value.filter((field) => field.group === group);
  }

  /**
   * Deep σύγκριση `draft` ↔ `saved`. Η ένωση των κλειδιών, όχι μόνο του
   * `saved`: μια ρύθμιση που δεν είχε ποτέ τιμή είναι ακριβώς η περίπτωση που
   * ο χρήστης ήρθε εδώ να διορθώσει (D18).
   */
  const changedKeys = computed<string[]>(() => {
    const keys = new Set([
      ...Object.keys(saved.value),
      ...Object.keys(draft.value),
    ]);

    return [...keys].filter(
      (key) => !deepEqual(draft.value[key], saved.value[key]),
    );
  });

  const isDirty = computed(() => changedKeys.value.length > 0);

  /**
   * Οι υποχρεωτικές ρυθμίσεις που δεν έχουν τιμή **τώρα, στη φόρμα**. Αυτές
   * κρατούν το σύστημα `UNCONFIGURED`, οπότε σημαδεύονται ορατά — χωρίς να
   * περιμένουμε το `/health/ready` να το πει.
   */
  const missingRequired = computed<string[]>(() =>
    fields.value
      .filter((field) => field.required && isBlank(draft.value[field.key]))
      .map((field) => field.key),
  );

  async function load(): Promise<void> {
    status.value = 'loading';
    loadError.value = null;

    try {
      // Παράλληλα: το schema δεν εξαρτάται από τις τιμές και το αντίστροφο.
      const [view, form] = await Promise.all([
        fetcher()(SETTINGS_ENDPOINT) as Promise<SettingsView>,
        fetcher()(SETTINGS_SCHEMA_ENDPOINT) as Promise<SettingsFormSchema>,
      ]);

      schema.value = form;
      applyView(view);
      fieldErrors.value = {};
      status.value = 'ready';
    } catch (error) {
      loadError.value = describeError(error);
      status.value = 'error';
    }
  }

  function setValue(key: SettingKey | string, value: unknown): void {
    draft.value = { ...draft.value, [key]: value };

    // Το σφάλμα αφορούσε την **προηγούμενη** τιμή· κρατώντας το, η φόρμα θα
    // κατηγορούσε τον χρήστη για κάτι που μόλις διόρθωσε.
    if (key in fieldErrors.value) {
      const next = { ...fieldErrors.value };
      delete next[key];
      fieldErrors.value = next;
    }
  }

  function reset(): void {
    draft.value = clone(saved.value);
    fieldErrors.value = {};
    saveError.value = null;
    saveStatus.value = 'idle';
  }

  /**
   * `true` μόνο όταν οι ρυθμίσεις γράφτηκαν. Δεν πετά ποτέ: η σελίδα διαβάζει
   * το αποτέλεσμα για να αποφασίσει αν θα δείξει toast επιτυχίας.
   */
  async function save(): Promise<boolean> {
    const keys = changedKeys.value;
    if (keys.length === 0) {
      return false;
    }

    const values = Object.fromEntries(
      keys.map((key) => [key, draft.value[key]]),
    );

    saveStatus.value = 'saving';
    saveError.value = null;
    fieldErrors.value = {};

    try {
      const view = (await fetcher()(SETTINGS_ENDPOINT, {
        method: 'PUT',
        body: { expectedVersion: version.value, values },
      })) as SettingsView;

      applyView(view);
      saveStatus.value = 'saved';

      // Η αποθήκευση μπορεί να σήκωσε το gate του D18 — το banner δεν έχει
      // λόγο να περιμένει τον επόμενο κύκλο polling για να το μάθει.
      await useHealthStore().check();

      return true;
    } catch (error) {
      applyError(error);
      saveStatus.value = 'error';
      return false;
    }
  }

  /** Η απάντηση του server γίνεται και `saved` και `draft`: μία αλήθεια. */
  function applyView(view: SettingsView): void {
    saved.value = clone(view.values ?? {});
    draft.value = clone(view.values ?? {});
    version.value = view.version ?? 0;
    resolvedFrom.value = { ...(view.resolvedFrom ?? {}) };
    ready.value = view.ready ?? false;
    problems.value = view.problems ?? [];
  }

  function applyError(error: unknown): void {
    const code = statusCodeOf(error);
    const body = (error as { data?: unknown } | null)?.data;

    if (code === 422) {
      const list = (body as SettingsUnprocessableBody | undefined)?.problems;
      const split = split422(list ?? []);

      if (applySplit(split)) {
        return;
      }
    }

    if (code === 400) {
      const list = (body as SettingsValidationErrorBody | undefined)?.errors;
      const split = split400(list ?? []);

      if (applySplit(split)) {
        return;
      }
    }

    if (code === 409) {
      saveError.value =
        'Οι ρυθμίσεις άλλαξαν από αλλού όσο τις επεξεργαζόσουν. ' +
        'Φόρτωσε ξανά τη σελίδα για να δεις την τρέχουσα εικόνα — οι αλλαγές ' +
        'σου δεν χάθηκαν από τη φόρμα.';
      return;
    }

    saveError.value = `Η αποθήκευση απέτυχε: ${describeError(error)}`;
  }

  /**
   * Ένα `422` μπορεί να φέρει **πολλά** problems για το ίδιο κλειδί — μία
   * γραμμή ανά άκυρο τμήμα (T31). Όλα μένουν ορατά: «κάτι στη λίστα φταίει»
   * πάνω σε οκτώ γραμμές δεν λέει ποια να διορθωθεί.
   */
  function split422(list: readonly ReadinessProblem[]): SplitErrors {
    return split(
      list.map((problem) => ({
        setting: problem.setting,
        message: problem.detail,
      })),
    );
  }

  function split400(
    list: readonly { setting: string; message: string }[],
  ): SplitErrors {
    return split(list);
  }

  /**
   * Χωρίζει τα σφάλματα σε «δείχνουν σε πεδίο της φόρμας» και «δεν δείχνουν
   * πουθενά». Τα δεύτερα —`expectedVersion`, `values`, `(body)` του `400`, ή
   * το `'(άγνωστη)'` που γράφει το readiness όταν δεν διάβασε καθόλου
   * ρυθμίσεις— **δεν** πετιούνται: ένα σφάλμα που δεν βρήκε πεδίο και εξαφανίζεται
   * αφήνει τη φόρμα να δείχνει επιτυχία σε αποθήκευση που δεν έγινε.
   */
  function split(
    list: readonly { setting: string; message: string }[],
  ): SplitErrors {
    const mapped: Record<string, string[]> = {};
    const orphans: string[] = [];

    for (const entry of list) {
      if (isKnownField(entry.setting)) {
        (mapped[entry.setting] ??= []).push(entry.message);
      } else {
        orphans.push(`${entry.setting}: ${entry.message}`);
      }
    }

    return { mapped, orphans };
  }

  /** `true` όταν κάτι όντως ειπώθηκε — αλλιώς ο καλών πέφτει στο γενικό μήνυμα. */
  function applySplit({ mapped, orphans }: SplitErrors): boolean {
    if (Object.keys(mapped).length > 0) {
      fieldErrors.value = mapped;
    }
    if (orphans.length > 0) {
      saveError.value = `Το αίτημα δεν έγινε δεκτό — ${orphans.join(' · ')}`;
    }

    return Object.keys(mapped).length > 0 || orphans.length > 0;
  }

  /**
   * Γνωστό πεδίο = πεδίο **του schema**. Το schema είναι η μόνη λίστα που
   * ξέρει η φόρμα· ό,τι δεν είναι εκεί δεν έχει control να το δείξει.
   */
  function isKnownField(key: string): boolean {
    return fields.value.some((field) => field.key === key);
  }

  return {
    schema,
    saved,
    draft,
    version,
    resolvedFrom,
    ready,
    problems,
    fieldErrors,
    status,
    loadError,
    saveStatus,
    saveError,
    groups,
    fields,
    changedKeys,
    isDirty,
    missingRequired,
    fieldsOf,
    load,
    setValue,
    reset,
    save,
  };
});

/**
 * Ο Nuxt εγκαθιστά το `$fetch` στο `globalThis`. Διαβάζεται τη στιγμή της
 * κλήσης —όχι σε import time— ώστε το store να μένει απλή μονάδα που τα tests
 * τροφοδοτούν με `vi.stubGlobal` (ίδιο μοτίβο με τα `health`/`triage`).
 */
function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}

/**
 * Βαθύ αντίγραφο, ώστε ο `draft` να μην μοιράζεται ένθετα αντικείμενα με το
 * `saved`: η λίστα τμημάτων επεξεργάζεται **επιτόπου** από το UI, και ένα
 * ρηχό αντίγραφο θα άλλαζε και τα δύο — δηλαδή το `changedKeys` δεν θα έβλεπε
 * ποτέ αλλαγή.
 *
 * Γραμμένο με το χέρι και όχι `structuredClone`: ό,τι περνά από `ref` είναι
 * reactive **proxy**, και το `structuredClone` πετά `DataCloneError` πάνω του.
 * Οι τιμές των ρυθμίσεων είναι εξ ορισμού JSON (ταξίδεψαν από το wire), οπότε
 * τρεις περιπτώσεις αρκούν.
 */
function clone<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => clone(item)) as T;
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }

  return value;
}

/**
 * Ίσο = ίδια δεδομένα. Οι λίστες συγκρίνονται **με τη σειρά** (η σειρά των
 * τμημάτων είναι επιλογή του χρήστη, όχι θόρυβος)· τα αντικείμενα **χωρίς**
 * σειρά κλειδιών (το `JSON.stringify` θα έλεγε ότι άλλαξε κάτι επειδή ένα
 * control ξαναέχτισε το object με άλλη σειρά).
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => deepEqual(item, b[index]));
  }

  if (isRecord(a) && isRecord(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => deepEqual(a[key], b[key]));
  }

  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Κενό string = απούσα τιμή — ίδιος κανόνας με το `requireSetting` του api. */
function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  return typeof value === 'string' && value.trim() === '';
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
