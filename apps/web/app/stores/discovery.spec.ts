import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { discoverySourceOf, useDiscoveryStore } from './discovery';

interface FetchOptions {
  query?: Record<string, string>;
}

type Handler = (url: string, options?: FetchOptions) => Promise<unknown>;

function stubFetch(handler: Handler): ReturnType<typeof vi.fn> {
  const mock = vi.fn(handler);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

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

describe('discoverySourceOf', () => {
  it('αντιστοιχίζει κάθε select control του schema στην πηγή του', () => {
    expect(discoverySourceOf('account-select')).toBe('mailAccounts');
    expect(discoverySourceOf('folder-select')).toBe('mailFolders');
    expect(discoverySourceOf('org-select')).toBe('deskOrganizations');
    expect(discoverySourceOf('department-select')).toBe('deskDepartments');
    expect(discoverySourceOf('model-select')).toBe('llmModels');
  });

  it('επιστρέφει null για control που δεν έχει πηγή — δεν εφευρίσκει λίστα', () => {
    expect(discoverySourceOf('text')).toBeNull();
    expect(discoverySourceOf('boolean')).toBeNull();
    expect(discoverySourceOf('string-list')).toBeNull();
  });
});

describe('useDiscoveryStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('φέρνει τους λογαριασμούς Mail με το email ως βοήθεια — κενό όνομα δεν επιλέγεται', async () => {
    const mock = stubFetch(() =>
      Promise.resolve([
        { id: 'acc-1', name: 'Support', primaryEmail: 'support@example.com' },
      ]),
    );
    const store = useDiscoveryStore();

    await store.load('mailAccounts');

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/accounts', {
      query: {},
    });
    expect(store.entry('mailAccounts').status).toBe('ready');
    expect(store.entry('mailAccounts').options).toEqual([
      { value: 'acc-1', label: 'Support', hint: 'support@example.com' },
    ]);
  });

  it('δεν ξαναχτυπά το api για πηγή που έχει ήδη φορτωθεί — lazy, μία φορά', async () => {
    const mock = stubFetch(() => Promise.resolve([]));
    const store = useDiscoveryStore();

    await store.load('llmModels');
    await store.load('llmModels');

    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('το refresh ξαναρωτά ακόμη κι όταν υπάρχει ήδη λίστα — ο χρήστης το ζήτησε ρητά', async () => {
    const mock = stubFetch(() => Promise.resolve([]));
    const store = useDiscoveryStore();

    await store.load('llmModels');
    await store.refresh('llmModels');

    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('οι φάκελοι ζητούνται για συγκεκριμένο λογαριασμό, με το path ως ετικέτα', async () => {
    const mock = stubFetch(() =>
      Promise.resolve([{ id: 'f-1', path: '/Inbox/Triage', name: 'Triage' }]),
    );
    const store = useDiscoveryStore();

    await store.load('mailFolders', 'acc-1');

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/folders', {
      query: { accountId: 'acc-1' },
    });
    expect(store.entry('mailFolders', 'acc-1').options).toEqual([
      { value: 'f-1', label: '/Inbox/Triage', hint: 'Triage' },
    ]);
  });

  it('άλλος λογαριασμός σημαίνει άλλη λίστα — η μία δεν σκεπάζει την άλλη', async () => {
    const mock = stubFetch((_url, options) =>
      Promise.resolve([
        {
          id: `f-${options?.query?.accountId}`,
          path: `/${options?.query?.accountId}`,
          name: 'x',
        },
      ]),
    );
    const store = useDiscoveryStore();

    await store.load('mailFolders', 'acc-1');
    await store.load('mailFolders', 'acc-2');

    expect(mock).toHaveBeenCalledTimes(2);
    expect(store.entry('mailFolders', 'acc-1').options[0]?.value).toBe('f-acc-1');
    expect(store.entry('mailFolders', 'acc-2').options[0]?.value).toBe('f-acc-2');
  });

  it('χωρίς λογαριασμό δεν ζητά καθόλου φακέλους — μια κλήση χωρίς accountId δεν έχει νόημα', async () => {
    const mock = stubFetch(() => Promise.resolve([]));
    const store = useDiscoveryStore();

    await store.load('mailFolders');

    expect(mock).not.toHaveBeenCalled();
    expect(store.entry('mailFolders').status).toBe('idle');
  });

  it('οργανισμός με βέβαιο 403 δείχνεται απενεργοποιημένος, με εξήγηση — δεν κρύβεται', async () => {
    stubFetch(() =>
      Promise.resolve([
        { id: 'org-1', name: 'Demo', accessible: true },
        { id: 'org-2', name: 'Production', accessible: false },
        { id: 'org-3', name: 'Άγνωστο', accessible: null },
      ]),
    );
    const store = useDiscoveryStore();

    await store.load('deskOrganizations');
    const options = store.entry('deskOrganizations').options;

    expect(options[0]).toEqual({ value: 'org-1', label: 'Demo' });
    expect(options[1]?.disabled).toBe(true);
    expect(options[1]?.hint).toContain('πρόσβαση');
    expect(options[2]?.disabled).toBeUndefined();
    expect(options[2]?.hint).toContain('άγνωστη');
  });

  it('μοντέλο χωρίς structured_outputs δείχνεται απενεργοποιημένο — το D10 φαίνεται πριν, όχι μετά', async () => {
    stubFetch(() =>
      Promise.resolve([
        { id: 'a/b', name: 'Καλό', supportsStructuredOutputs: true },
        { id: 'c/d', name: 'Ασύμβατο', supportsStructuredOutputs: false },
      ]),
    );
    const store = useDiscoveryStore();

    await store.load('llmModels');
    const options = store.entry('llmModels').options;

    expect(options[0]).toEqual({ value: 'a/b', label: 'Καλό' });
    expect(options[1]?.disabled).toBe(true);
    expect(options[1]?.hint).toContain('structured_outputs');
  });

  it('το προεπιλεγμένο τμήμα του org σημειώνεται στη λίστα', async () => {
    stubFetch(() =>
      Promise.resolve([
        { id: 'dep-1', name: 'Πωλήσεις', isDefault: true },
        { id: 'dep-2', name: 'Τεχνικό', isDefault: false },
      ]),
    );
    const store = useDiscoveryStore();

    await store.load('deskDepartments', 'org-1');
    const options = store.entry('deskDepartments', 'org-1').options;

    expect(options[0]?.hint).toContain('προεπιλογή');
    expect(options[1]?.hint).toBeUndefined();
  });

  it('αποτυχία κρατά το μήνυμα του api και δηλώνεται ρητά — η φόρμα θα πέσει σε ελεύθερη εισαγωγή', async () => {
    stubFetch(() =>
      Promise.reject(
        fetchError(502, {
          message:
            'Το Zoho Mail δεν απάντησε (HTTP 401). Έλεγξε τα credentials.',
        }),
      ),
    );
    const store = useDiscoveryStore();

    await store.load('mailAccounts');
    const entry = store.entry('mailAccounts');

    expect(entry.status).toBe('error');
    expect(entry.error).toContain('Zoho Mail');
    expect(entry.options).toEqual([]);
  });

  it('μια αποτυχία δεν κλειδώνει την πηγή — η επόμενη προσπάθεια ξαναρωτά', async () => {
    let failing = true;
    const mock = stubFetch(() =>
      failing
        ? Promise.reject(fetchError(502, { message: 'κάτω' }))
        : Promise.resolve([
            { id: 'acc-1', name: 'Support', primaryEmail: 'a@b.c' },
          ]),
    );
    const store = useDiscoveryStore();

    await store.load('mailAccounts');
    failing = false;
    await store.load('mailAccounts');

    expect(mock).toHaveBeenCalledTimes(2);
    expect(store.entry('mailAccounts').status).toBe('ready');
  });

  it('πηγή που δεν ζητήθηκε ποτέ είναι "idle" με κενή λίστα — όχι undefined στη σελίδα', () => {
    const store = useDiscoveryStore();

    expect(store.entry('deskOrganizations')).toEqual({
      status: 'idle',
      options: [],
      error: null,
    });
  });
});
