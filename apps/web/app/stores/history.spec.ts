import type { SettingsHistoryView } from '@auto-tickets/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HISTORY_DEFAULT_LIMIT,
  useHistoryStore,
} from './history';

const HISTORY_FIXTURE: SettingsHistoryView = {
  entries: [
    {
      version: 2,
      changes: [
        {
          key: 'pollPageSize',
          from: 25,
          to: 30,
          fromSource: 'db',
        },
      ],
      changedAt: '2026-07-29T09:00:00.000Z',
      changedBy: 'admin-api',
    },
    {
      version: 1,
      changes: [
        {
          key: 'pollPageSize',
          from: 50,
          to: 25,
          fromSource: 'env',
        },
      ],
      changedAt: '2026-07-28T09:00:00.000Z',
      changedBy: 'admin-api',
    },
  ],
};

function stubFetch(
  impl: (request: string, options?: unknown) => Promise<unknown>,
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(impl);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

describe('useHistoryStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ξεκινά χωρίς εγγραφές, σε κατάσταση idle', () => {
    const store = useHistoryStore();

    expect(store.entries).toEqual([]);
    expect(store.status).toBe('idle');
    expect(store.error).toBeNull();
  });

  it('load() ζητά το σωστό URL με το προεπιλεγμένο limit', async () => {
    const mock = stubFetch(() => Promise.resolve(HISTORY_FIXTURE));
    const store = useHistoryStore();

    await store.load();

    expect(mock).toHaveBeenCalledWith('/api/admin/settings/history', {
      query: { limit: HISTORY_DEFAULT_LIMIT },
    });
  });

  it('load() γεμίζει τις εγγραφές από το api, νεότερη πρώτη όπως τις έστειλε', async () => {
    stubFetch(() => Promise.resolve(HISTORY_FIXTURE));
    const store = useHistoryStore();

    await store.load();

    expect(store.status).toBe('ready');
    expect(store.entries).toEqual(HISTORY_FIXTURE.entries);
  });

  it('άδειο ιστορικό φτάνει σε ready με κενή λίστα — δεν είναι σφάλμα', async () => {
    stubFetch(() => Promise.resolve({ entries: [] }));
    const store = useHistoryStore();

    await store.load();

    expect(store.status).toBe('ready');
    expect(store.entries).toEqual([]);
    expect(store.error).toBeNull();
  });

  it('σφάλμα δικτύου δείχνει ορατό μήνυμα και δεν αδειάζει τις υπάρχουσες εγγραφές', async () => {
    let shouldFail = false;
    stubFetch(() => {
      if (shouldFail) {
        return Promise.reject(new Error('fetch failed'));
      }
      return Promise.resolve(HISTORY_FIXTURE);
    });
    const store = useHistoryStore();

    await store.load();
    expect(store.entries).toEqual(HISTORY_FIXTURE.entries);

    shouldFail = true;
    await store.load();

    expect(store.status).toBe('error');
    expect(store.error).not.toBeNull();
    expect(store.entries).toEqual(HISTORY_FIXTURE.entries);
  });

  it('σφάλμα με μήνυμα από το api το δείχνει αυτούσιο', async () => {
    stubFetch(() =>
      Promise.reject({
        data: { message: 'Η παράμετρος \'limit\' πρέπει να είναι ακέραιος από 1 έως 200.' },
      }),
    );
    const store = useHistoryStore();

    await store.load();

    expect(store.error).toContain("από 1 έως 200");
  });

  it('loadMore() μεγαλώνει το limit και ξαναζητά ολόκληρη τη λίστα', async () => {
    const mock = stubFetch(() => Promise.resolve(HISTORY_FIXTURE));
    const store = useHistoryStore();

    await store.load();
    await store.loadMore();

    expect(mock).toHaveBeenLastCalledWith('/api/admin/settings/history', {
      query: { limit: HISTORY_DEFAULT_LIMIT + 20 },
    });
  });

  it('hasMore είναι true όταν οι εγγραφές φτάνουν το ζητηθέν limit — ένδειξη, όχι βεβαιότητα', async () => {
    stubFetch(() =>
      Promise.resolve({
        entries: Array.from({ length: HISTORY_DEFAULT_LIMIT }, (_unused, index) => ({
          version: index + 1,
          changes: [],
          changedAt: '2026-07-29T09:00:00.000Z',
          changedBy: 'admin-api',
        })),
      }),
    );
    const store = useHistoryStore();

    await store.load();

    expect(store.hasMore).toBe(true);
  });

  it('hasMore είναι false όταν οι εγγραφές είναι λιγότερες από το limit', async () => {
    stubFetch(() => Promise.resolve(HISTORY_FIXTURE));
    const store = useHistoryStore();

    await store.load();

    expect(store.hasMore).toBe(false);
  });
});
