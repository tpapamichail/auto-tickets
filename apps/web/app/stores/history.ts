import type { SettingsHistoryEntry, SettingsHistoryView } from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

const HISTORY_ENDPOINT = '/api/admin/settings/history';

/** Ίδιο με το `DEFAULT_HISTORY_LIMIT` του api — η πρώτη φόρτωση δεν το στέλνει τυχαία. */
export const HISTORY_DEFAULT_LIMIT = 20;

/** Πόσο μεγαλώνει το παράθυρο σε κάθε "Περισσότερα". */
const LOAD_MORE_STEP = 20;

/** Ίδιο με το `MAX_HISTORY_LIMIT` του api — μεγαλύτερο απορρίπτεται με `400`. */
const MAX_HISTORY_LIMIT = 200;

export type HistoryStatus = 'idle' | 'loading' | 'ready' | 'error';

type Fetcher = (
  request: string,
  options?: { query?: Record<string, string | number> },
) => Promise<unknown>;

/**
 * Το ιστορικό ρυθμίσεων (T45) — `GET /admin/settings/history` σε μορφή που
 * καταναλώνει το UI.
 *
 * ── Όχι πραγματικό pagination ──────────────────────────────────────────
 * Το endpoint (T31/T35) δέχεται μόνο `?limit=` (1..200) και επιστρέφει τις
 * `limit` πιο πρόσφατες εγγραφές — καμία σελίδα, κανένα cursor, κανένα
 * `total`. Το `loadMore()` γι' αυτό δεν «γυρίζει σελίδα»: ζητά **μεγαλύτερο**
 * παράθυρο από την αρχή. Το `hasMore` είναι ένδειξη όχι βεβαιότητα — αν οι
 * εγγραφές που ήρθαν είναι όσες ζητήθηκαν, μπορεί να υπάρχουν κι άλλες, αλλά
 * χωρίς `total` δεν το ξέρουμε σίγουρα.
 *
 * ── Σφάλμα δικτύου δεν αδειάζει σιωπηλά τη λίστα ────────────────────────
 * Ό,τι είχε ήδη φορτωθεί μένει ορατό· μόνο το `error` γεμίζει — ίδιο πνεύμα
 * με το `stale` του dashboard store.
 */
export const useHistoryStore = defineStore('history', () => {
  const entries = ref<SettingsHistoryEntry[]>([]);
  const status = ref<HistoryStatus>('idle');
  const error = ref<string | null>(null);
  const limit = ref(HISTORY_DEFAULT_LIMIT);

  /**
   * `true` όταν οι εγγραφές που ήρθαν φτάνουν το ζητηθέν `limit` — δηλαδή
   * υπάρχει πιθανότητα να υπάρχουν κι άλλες πιο παλιές. Το api δεν δίνει
   * `total`, οπότε αυτό είναι το καλύτερο σήμα που έχουμε.
   */
  const hasMore = computed(
    () => entries.value.length >= limit.value && limit.value < MAX_HISTORY_LIMIT,
  );

  async function load(): Promise<void> {
    status.value = 'loading';
    error.value = null;

    try {
      const view = (await fetcher()(HISTORY_ENDPOINT, {
        query: { limit: limit.value },
      })) as SettingsHistoryView;

      entries.value = [...(view.entries ?? [])];
      status.value = 'ready';
    } catch (err) {
      error.value = describeError(err);
      status.value = 'error';
    }
  }

  /** Ρητό αίτημα του χειριστή για παλιότερες εγγραφές. */
  async function loadMore(): Promise<void> {
    limit.value = Math.min(limit.value + LOAD_MORE_STEP, MAX_HISTORY_LIMIT);
    await load();
  }

  return { entries, status, error, limit, hasMore, load, loadMore };
});

/**
 * Ο Nuxt εγκαθιστά το `$fetch` στο `globalThis` — ίδιο μοτίβο με τα
 * `settings`/`dashboard`/`discovery` stores.
 */
function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}

function describeError(error: unknown): string {
  const body = (error as { data?: unknown } | null)?.data as
    | { message?: unknown }
    | undefined;

  if (typeof body?.message === 'string' && body.message !== '') {
    return body.message;
  }

  return error instanceof Error ? error.message : 'άγνωστο σφάλμα';
}
