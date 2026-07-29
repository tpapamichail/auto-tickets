import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DASHBOARD_POLL_INTERVAL_MS, useDashboardStore } from './dashboard';

const STATS_FIXTURE = {
  total: 12,
  byStatus: {
    CLAIMED: 0,
    CLASSIFIED: 0,
    TICKETED: 5,
    APPENDED: 1,
    SKIPPED: 3,
    NEEDS_REVIEW: 2,
    FAILED: 1,
  },
  byDecisionPath: { RULE: 6, LLM: 4, THREAD_MATCH: 1, FALLBACK: 1 },
  shadow: 12,
};

const SHADOW_REPORT_FIXTURE = {
  range: { from: '2026-07-28T00:00:00.000Z', to: '2026-07-29T00:00:00.000Z' },
  totals: {
    CREATE_TICKET: 5,
    APPEND_TO_TICKET: 1,
    NEEDS_REVIEW: 2,
    SKIP: 3,
    FAILED: 1,
    OTHER: 0,
  },
  byDecisionPath: { RULE: 6, THREAD_MATCH: 1, LLM: 4, FALLBACK: 1 },
  confidenceDistribution: [],
  lowestConfidence: [],
};

/**
 * Ένα ελάχιστο `document` double — μόνο ό,τι χρειάζεται το store:
 * `hidden` και `visibilitychange`. Το node environment δεν έχει DOM, οπότε το
 * store διαβάζει `globalThis.document` τη στιγμή της κλήσης (ίδιο μοτίβο με
 * το `$fetch`) ώστε το test να το τροφοδοτήσει με `vi.stubGlobal`.
 */
function stubDocument(initialHidden: boolean): { setHidden: (value: boolean) => void } {
  let hidden = initialHidden;
  const listeners = new Set<() => void>();

  vi.stubGlobal('document', {
    get hidden() {
      return hidden;
    },
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
  });

  return {
    setHidden(value: boolean) {
      hidden = value;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function stubFetch(
  impl: (request: string, options?: unknown) => Promise<unknown>,
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(impl);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

describe('useDashboardStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ξεκινά χωρίς δεδομένα και με περίοδο 24 ωρών', () => {
    const store = useDashboardStore();

    expect(store.stats).toBeNull();
    expect(store.shadowReport).toBeNull();
    expect(store.hours).toBe(24);
    expect(store.stale).toBe(false);
    expect(store.lastUpdatedAt).toBeNull();
    expect(store.lastUpdatedLabel).toBeNull();
  });

  it('το lastUpdatedLabel δείχνει ώρα HH:MM:SS μετά από επιτυχές refresh', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-29T10:15:30.000Z'));
    stubFetch((request) =>
      request === '/api/admin/stats'
        ? Promise.resolve(STATS_FIXTURE)
        : Promise.resolve(SHADOW_REPORT_FIXTURE),
    );
    const store = useDashboardStore();

    await store.refresh();

    expect(store.lastUpdatedLabel).toMatch(/^\d{1,2}:\d{2}:\d{2}/);
  });

  it('το refresh() γεμίζει stats και shadowReport από τα δύο endpoints με το τρέχον hours', async () => {
    const mock = stubFetch((request) =>
      request === '/api/admin/stats'
        ? Promise.resolve(STATS_FIXTURE)
        : Promise.resolve(SHADOW_REPORT_FIXTURE),
    );
    const store = useDashboardStore();

    await store.refresh();

    expect(mock).toHaveBeenCalledWith('/api/admin/stats', {
      query: { hours: 24 },
    });
    expect(mock).toHaveBeenCalledWith(
      '/api/admin/shadow-report',
      expect.objectContaining({
        query: expect.objectContaining({
          from: expect.any(String),
          to: expect.any(String),
        }),
      }),
    );
    expect(store.stats).toEqual(STATS_FIXTURE);
    expect(store.shadowReport).toEqual(SHADOW_REPORT_FIXTURE);
    expect(store.stale).toBe(false);
    expect(store.lastUpdatedAt).not.toBeNull();
  });

  it('σφάλμα δικτύου κρατά τα προηγούμενα stats/shadowReport και σημειώνει stale', async () => {
    let shouldFail = false;
    stubFetch((request) => {
      if (shouldFail) {
        return Promise.reject(new Error('fetch failed'));
      }
      return request === '/api/admin/stats'
        ? Promise.resolve(STATS_FIXTURE)
        : Promise.resolve(SHADOW_REPORT_FIXTURE);
    });
    const store = useDashboardStore();

    await store.refresh();
    expect(store.stale).toBe(false);
    const updatedAtAfterSuccess = store.lastUpdatedAt;

    shouldFail = true;
    await store.refresh();

    expect(store.stats).toEqual(STATS_FIXTURE);
    expect(store.shadowReport).toEqual(SHADOW_REPORT_FIXTURE);
    expect(store.stale).toBe(true);
    expect(store.lastUpdatedAt).toBe(updatedAtAfterSuccess);
  });

  it('setHours αλλάζει την περίοδο και ξαναφορτώνει με το νέο hours', async () => {
    const mock = stubFetch((request) =>
      request === '/api/admin/stats'
        ? Promise.resolve(STATS_FIXTURE)
        : Promise.resolve(SHADOW_REPORT_FIXTURE),
    );
    const store = useDashboardStore();

    store.setHours(72);
    await vi.waitFor(() => {
      expect(mock).toHaveBeenCalledWith('/api/admin/stats', {
        query: { hours: 72 },
      });
    });
    expect(store.hours).toBe(72);
  });

  it('setHours με την ίδια τιμή δεν ξαναφορτώνει', () => {
    const mock = stubFetch(() => Promise.resolve(STATS_FIXTURE));
    const store = useDashboardStore();

    store.setHours(24);

    expect(mock).not.toHaveBeenCalled();
  });

  it('κάνει poll κάθε 30 δευτερόλεπτα όσο η σελίδα είναι ορατή', async () => {
    vi.useFakeTimers();
    stubDocument(false);
    const mock = stubFetch(() => Promise.resolve(STATS_FIXTURE));
    const store = useDashboardStore();

    store.start();
    expect(mock).toHaveBeenCalledTimes(2); // stats + shadow-report

    await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_INTERVAL_MS);
    expect(mock).toHaveBeenCalledTimes(4);

    store.stop();
  });

  it('σταματά το polling όταν το tab γίνεται hidden, και ξαναξεκινά όταν γίνεται ορατό', async () => {
    vi.useFakeTimers();
    const doc = stubDocument(false);
    const mock = stubFetch(() => Promise.resolve(STATS_FIXTURE));
    const store = useDashboardStore();

    store.start();
    expect(mock).toHaveBeenCalledTimes(2);

    doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_INTERVAL_MS * 3);
    expect(mock).toHaveBeenCalledTimes(2); // καθόλου νέα κλήση όσο hidden

    doc.setHidden(false);
    expect(mock).toHaveBeenCalledTimes(4); // άμεσο refresh μόλις ξαναγίνει ορατό

    await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_INTERVAL_MS);
    expect(mock).toHaveBeenCalledTimes(6);

    store.stop();
  });

  it('stop() σταματά οριστικά — δεν ξαναξεκινά ούτε σε επόμενο visibilitychange', async () => {
    vi.useFakeTimers();
    const doc = stubDocument(false);
    const mock = stubFetch(() => Promise.resolve(STATS_FIXTURE));
    const store = useDashboardStore();

    store.start();
    expect(mock).toHaveBeenCalledTimes(2);

    store.stop();
    doc.setHidden(true);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_INTERVAL_MS * 3);

    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('δεύτερο start() δεν ξεκινά δεύτερο poller', async () => {
    vi.useFakeTimers();
    stubDocument(false);
    const mock = stubFetch(() => Promise.resolve(STATS_FIXTURE));
    const store = useDashboardStore();

    store.start();
    store.start();

    await vi.advanceTimersByTimeAsync(DASHBOARD_POLL_INTERVAL_MS);

    expect(mock).toHaveBeenCalledTimes(4); // 2× immediate + 2× ένα poll, όχι 8
    store.stop();
  });
});
