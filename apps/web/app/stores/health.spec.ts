import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HEALTH_POLL_INTERVAL_MS, useHealthStore } from './health';

/**
 * Το πραγματικό σώμα του `GET /health/ready` όταν λείπουν ρυθμίσεις: το
 * Terminus απαντά 503 και βάζει τον πεσμένο indicator στο `error.<key>`. Το
 * `settings` κουβαλά τη λίστα `problems` (D18) — από εκεί βγαίνουν τα ονόματα
 * των κλειδιών που πρέπει να δει ο χειριστής.
 */
const UNCONFIGURED_BODY = {
  status: 'error',
  info: {
    mongodb: { status: 'up' },
    redis: { status: 'up' },
    triage_worker: { status: 'up' },
  },
  error: {
    settings: {
      status: 'down',
      problems: [
        {
          code: 'MISSING_SETTING',
          setting: 'zohoMailAccountId',
          detail: 'Η υποχρεωτική ρύθμιση "zohoMailAccountId" δεν έχει οριστεί.',
        },
        {
          code: 'MISSING_SETTING',
          setting: 'openRouterApiKey',
          detail: 'Η υποχρεωτική ρύθμιση "openRouterApiKey" δεν έχει οριστεί.',
        },
      ],
    },
  },
  details: {},
};

/** Το ίδιο σχήμα, αλλά έπεσε υποδομή — αυτό δεν είναι «αρύθμιστο». */
const INFRA_DOWN_BODY = {
  status: 'error',
  info: {},
  error: {
    mongodb: { status: 'down', message: 'timeout of 1500ms exceeded' },
  },
  details: {},
};

interface FetchErrorLike extends Error {
  statusCode?: number;
  data?: unknown;
}

function fetchError(statusCode: number, data: unknown): FetchErrorLike {
  const error = new Error(`HTTP ${statusCode}`) as FetchErrorLike;
  error.statusCode = statusCode;
  error.data = data;
  return error;
}

function stubFetch(impl: () => Promise<unknown>): ReturnType<typeof vi.fn> {
  const mock = vi.fn(impl);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

describe('useHealthStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ξεκινά σε "unknown" — πριν την πρώτη απάντηση δεν ισχυριζόμαστε τίποτα', () => {
    const store = useHealthStore();

    expect(store.status).toBe('unknown');
    expect(store.missingKeys).toEqual([]);
  });

  it('γίνεται "ok" όταν το /api/health/ready απαντά 200', async () => {
    const mock = stubFetch(() => Promise.resolve({ status: 'ok' }));
    const store = useHealthStore();

    await store.check();

    expect(mock).toHaveBeenCalledWith('/api/health/ready');
    expect(store.status).toBe('ok');
    expect(store.missingKeys).toEqual([]);
  });

  it('γίνεται "unconfigured" στο 503 των ρυθμίσεων και ονομάζει τα κλειδιά που λείπουν', async () => {
    stubFetch(() => Promise.reject(fetchError(503, UNCONFIGURED_BODY)));
    const store = useHealthStore();

    await store.check();

    expect(store.status).toBe('unconfigured');
    expect(store.missingKeys).toEqual([
      'zohoMailAccountId',
      'openRouterApiKey',
    ]);
    expect(store.problems).toHaveLength(2);
  });

  it('δεν επαναλαμβάνει το ίδιο κλειδί όταν δύο problems δείχνουν στην ίδια ρύθμιση', async () => {
    stubFetch(() =>
      Promise.reject(
        fetchError(503, {
          status: 'error',
          error: {
            settings: {
              status: 'down',
              problems: [
                {
                  code: 'FOLDER_NOT_FOUND',
                  setting: 'zohoMailAccountId',
                  detail: 'α',
                },
                {
                  code: 'MISSING_SETTING',
                  setting: 'zohoMailAccountId',
                  detail: 'β',
                },
              ],
            },
          },
        }),
      ),
    );
    const store = useHealthStore();

    await store.check();

    expect(store.missingKeys).toEqual(['zohoMailAccountId']);
  });

  it('γίνεται "down" σε 503 που δεν αφορά ρυθμίσεις — πεσμένη Mongo δεν είναι αρύθμιστο σύστημα', async () => {
    stubFetch(() => Promise.reject(fetchError(503, INFRA_DOWN_BODY)));
    const store = useHealthStore();

    await store.check();

    expect(store.status).toBe('down');
    expect(store.missingKeys).toEqual([]);
  });

  it('γίνεται "down" σε 500', async () => {
    stubFetch(() => Promise.reject(fetchError(500, { message: 'boom' })));
    const store = useHealthStore();

    await store.check();

    expect(store.status).toBe('down');
  });

  it('γίνεται "down" σε network error — το api δεν σηκώθηκε καθόλου', async () => {
    stubFetch(() => Promise.reject(new Error('fetch failed')));
    const store = useHealthStore();

    await store.check();

    expect(store.status).toBe('down');
  });

  it('επιστρέφει σε "ok" μόλις οι ρυθμίσεις συμπληρωθούν — χωρίς restart', async () => {
    let unconfigured = true;
    stubFetch(() =>
      unconfigured
        ? Promise.reject(fetchError(503, UNCONFIGURED_BODY))
        : Promise.resolve({ status: 'ok' }),
    );
    const store = useHealthStore();

    await store.check();
    expect(store.status).toBe('unconfigured');

    unconfigured = false;
    await store.check();

    expect(store.status).toBe('ok');
    expect(store.missingKeys).toEqual([]);
  });

  it('κάνει poll κάθε 15 δευτερόλεπτα όσο τρέχει, και σταματά στο stop()', async () => {
    vi.useFakeTimers();
    const mock = stubFetch(() => Promise.resolve({ status: 'ok' }));
    const store = useHealthStore();

    expect(HEALTH_POLL_INTERVAL_MS).toBe(15_000);

    store.start();
    expect(mock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HEALTH_POLL_INTERVAL_MS);
    expect(mock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(HEALTH_POLL_INTERVAL_MS);
    expect(mock).toHaveBeenCalledTimes(3);

    store.stop();
    await vi.advanceTimersByTimeAsync(HEALTH_POLL_INTERVAL_MS * 3);
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('δεύτερο start() δεν ξεκινά δεύτερο poller', async () => {
    vi.useFakeTimers();
    const mock = stubFetch(() => Promise.resolve({ status: 'ok' }));
    const store = useHealthStore();

    store.start();
    store.start();

    await vi.advanceTimersByTimeAsync(HEALTH_POLL_INTERVAL_MS);

    expect(mock).toHaveBeenCalledTimes(2);
    store.stop();
  });
});
