import type { ReadinessProblem } from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

/**
 * Η κατάσταση του backend, όπως τη βλέπει το UI (D18/D22).
 *
 * Το `/health/ready` λέει **δύο διαφορετικά πράγματα** με τον ίδιο κωδικό 503:
 * «λείπουν ρυθμίσεις» και «έπεσε κάτι». Η διάκριση γίνεται από το σώμα — ο
 * indicator `settings` κουβαλά τη λίστα `problems`. Χωρίς τη διάκριση, ένα
 * αρύθμιστο σύστημα θα φαινόταν χαλασμένο και ο χειριστής δεν θα είχε λόγο να
 * πάει στις Ρυθμίσεις, που είναι ακριβώς το μονοπάτι της διόρθωσης.
 */
export type HealthStatus = 'unknown' | 'ok' | 'unconfigured' | 'down';

/** Πόσο συχνά ρωτάμε. Αρκετά αραιά για να μη θορυβεί, αρκετά πυκνά ώστε μια
 *  διόρθωση ρυθμίσεων να φαίνεται μέσα σε έναν κύκλο. */
export const HEALTH_POLL_INTERVAL_MS = 15_000;

/** Το endpoint είναι **πάντα** same-origin: το token μένει στον Nitro proxy. */
const READY_ENDPOINT = '/api/health/ready';

type Fetcher = (request: string) => Promise<unknown>;

export const useHealthStore = defineStore('health', () => {
  const status = ref<HealthStatus>('unknown');
  const problems = ref<readonly ReadinessProblem[]>([]);
  /** Η στιγμή της τελευταίας **επιτυχημένης ή αποτυχημένης** απάντησης. */
  const lastCheckedAt = ref<number | null>(null);

  /** Τα ονόματα των ρυθμίσεων που φταίνε — χωρίς επαναλήψεις, με σειρά. */
  const missingKeys = computed<string[]>(() => [
    ...new Set(problems.value.map((problem) => problem.setting)),
  ]);

  // Ο timer δεν είναι state: δεν επιστρέφεται, άρα μένει έξω από το store.
  let timer: ReturnType<typeof setInterval> | null = null;

  async function check(): Promise<void> {
    try {
      await fetcher()(READY_ENDPOINT);
      status.value = 'ok';
      problems.value = [];
    } catch (error) {
      const settingsProblems = readSettingsProblems(error);

      if (settingsProblems === null) {
        status.value = 'down';
        problems.value = [];
      } else {
        status.value = 'unconfigured';
        problems.value = settingsProblems;
      }
    } finally {
      lastCheckedAt.value = Date.now();
    }
  }

  function start(): void {
    if (timer !== null) {
      return;
    }

    void check();
    timer = setInterval(() => {
      void check();
    }, HEALTH_POLL_INTERVAL_MS);
  }

  function stop(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    status,
    problems,
    missingKeys,
    lastCheckedAt,
    check,
    start,
    stop,
  };
});

/**
 * Ο Nuxt εγκαθιστά το `$fetch` στο `globalThis`. Το διαβάζουμε τη στιγμή της
 * κλήσης —όχι σε import time— ώστε το store να μένει μια απλή μονάδα που τα
 * tests μπορούν να τροφοδοτήσουν με `vi.stubGlobal`.
 */
function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}

/**
 * Βγάζει τα `problems` του indicator `settings` από ένα σφάλμα του ofetch.
 * `null` σημαίνει «αυτό δεν είναι θέμα ρυθμίσεων» — δηλαδή `down`.
 */
function readSettingsProblems(error: unknown): readonly ReadinessProblem[] | null {
  const body = (error as { data?: unknown } | null)?.data;
  const settings = (body as { error?: Record<string, unknown> } | null)?.error?.[
    'settings'
  ];
  const problems = (settings as { problems?: unknown } | null)?.problems;

  if (!Array.isArray(problems) || problems.length === 0) {
    return null;
  }

  return problems.filter(isReadinessProblem);
}

function isReadinessProblem(value: unknown): value is ReadinessProblem {
  const candidate = value as ReadinessProblem | null;
  return (
    typeof candidate?.code === 'string' && typeof candidate.setting === 'string'
  );
}
