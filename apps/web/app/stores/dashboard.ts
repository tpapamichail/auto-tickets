import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import type { ShadowReport, StatsView } from '@auto-tickets/shared';

const STATS_ENDPOINT = '/api/admin/stats';
const SHADOW_REPORT_ENDPOINT = '/api/admin/shadow-report';

/** Κάθε πόσο ρωτάμε όσο η σελίδα είναι ορατή. */
export const DASHBOARD_POLL_INTERVAL_MS = 30_000;

/** Οι τρεις επιλογές του selector περιόδου. `168` = 7 μέρες. */
export const DASHBOARD_PERIOD_HOURS = [24, 72, 168] as const;
export type DashboardPeriodHours = (typeof DASHBOARD_PERIOD_HOURS)[number];

const DEFAULT_HOURS: DashboardPeriodHours = 24;

type Fetcher = (
  request: string,
  options?: { query?: Record<string, string | number> },
) => Promise<unknown>;

export const useDashboardStore = defineStore('dashboard', () => {
  const hours = ref<DashboardPeriodHours>(DEFAULT_HOURS);
  const stats = ref<StatsView | null>(null);
  const shadowReport = ref<ShadowReport | null>(null);
  const lastUpdatedAt = ref<number | null>(null);
  const stale = ref(false);

  async function refresh(): Promise<void> {
    const to = new Date();
    const from = new Date(to.getTime() - hours.value * 60 * 60 * 1000);

    try {
      const [statsResult, shadowResult] = await Promise.all([
        fetcher()(STATS_ENDPOINT, { query: { hours: hours.value } }),
        fetcher()(SHADOW_REPORT_ENDPOINT, {
          query: { from: from.toISOString(), to: to.toISOString() },
        }),
      ]);

      stats.value = statsResult as StatsView;
      shadowReport.value = shadowResult as ShadowReport;
      stale.value = false;
      lastUpdatedAt.value = Date.now();
    } catch {
      // Κρατάμε ό,τι υπήρχε ήδη σε stats/shadowReport — μόνο η ένδειξη αλλάζει.
      stale.value = true;
    }
  }

  /** Αλλαγή περιόδου: ξαναφορτώνει άμεσα, χωρίς να περιμένει το επόμενο poll. */
  function setHours(next: DashboardPeriodHours): void {
    if (hours.value === next) {
      return;
    }
    hours.value = next;
    void refresh();
  }

  // Ο timer και ο visibility listener δεν είναι state — μένουν έξω από το store.
  let timer: ReturnType<typeof setInterval> | null = null;
  let visibilityListener: (() => void) | null = null;

  function startPolling(): void {
    if (timer !== null) {
      return;
    }
    void refresh();
    timer = setInterval(() => {
      void refresh();
    }, DASHBOARD_POLL_INTERVAL_MS);
  }

  function stopPolling(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  /**
   * Ξεκινά το polling αν η σελίδα είναι ορατή τώρα, και εγγράφεται στο
   * `visibilitychange` ώστε να σταματά/ξαναξεκινά μαζί με την ορατότητα του
   * tab — ένα κρυφό tab δεν έχει λόγο να χτυπά το api κάθε 30 δευτερόλεπτα.
   */
  function start(): void {
    if (isPageVisible()) {
      startPolling();
    }

    if (visibilityListener === null) {
      const doc = visibilityDocument();
      if (doc !== null) {
        visibilityListener = () => {
          if (isPageVisible()) {
            startPolling();
          } else {
            stopPolling();
          }
        };
        doc.addEventListener('visibilitychange', visibilityListener);
      }
    }
  }

  function stop(): void {
    stopPolling();
    const doc = visibilityDocument();
    if (doc !== null && visibilityListener !== null) {
      doc.removeEventListener('visibilitychange', visibilityListener);
    }
    visibilityListener = null;
  }

  /** «Τελευταία ενημέρωση HH:MM:SS» — `null` πριν το πρώτο επιτυχές refresh. */
  const lastUpdatedLabel = computed<string | null>(() => {
    if (lastUpdatedAt.value === null) {
      return null;
    }
    return new Date(lastUpdatedAt.value).toLocaleTimeString('el-GR');
  });

  return {
    hours,
    stats,
    shadowReport,
    lastUpdatedAt,
    lastUpdatedLabel,
    stale,
    refresh,
    setHours,
    start,
    stop,
  };
});

interface VisibilityDocument {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** `null` όταν δεν υπάρχει `document` καθόλου — δεν το υποθέτουμε. */
function visibilityDocument(): VisibilityDocument | null {
  const candidate = (globalThis as { document?: VisibilityDocument }).document;
  return typeof candidate === 'object' && candidate !== null ? candidate : null;
}

/** Χωρίς `document` θεωρούμε ορατό — δεν υπάρχει tab να κρυφτεί. */
function isPageVisible(): boolean {
  const doc = visibilityDocument();
  return doc === null ? true : !doc.hidden;
}

function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}
