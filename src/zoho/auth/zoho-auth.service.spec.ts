import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import nock from 'nock';

import { AppConfigService } from '../../config/app-config.service';
import { TokenCipher } from '../../common/crypto/token-cipher';
import {
  OAuthTokenRepository,
  StoredToken,
} from '../../persistence/repositories/oauth-token.repository';
import { ZohoService } from '../../persistence/schemas/oauth-token.schema';
import { ZohoAuthError, ZohoAuthService } from './zoho-auth.service';

const ACCOUNTS_HOST = 'https://accounts.zoho.test';
const TOKEN_PATH = '/oauth/v2/token';
const CLIENT_ID = '1000.CLIENTID';
const CLIENT_SECRET = 'super-secret-client-secret';
const MAIL_REFRESH = '1000.mail-refresh-token.aaa';
const DESK_REFRESH = '1000.desk-refresh-token.bbb';
const ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const MINUTE = 60_000;

/**
 * ΧΡΟΝΟΣ ΣΤΑ TESTS: κανένα fake timer και κανένα πραγματικό `sleep`.
 * Η λήξη ελέγχεται με **σχετικά** `expiresAt` (`now + 3'`, `now + 30'`),
 * που είναι ό,τι ακριβώς κοιτά ο έλεγχος του service. Οι μόνες
 * καθυστερήσεις είναι στο mock (`nock().delay()`), ώστε να αποδεικνύεται
 * ότι οι ταυτόχρονες κλήσεις πραγματικά επικαλύπτονται.
 */
function inMinutes(minutes: number): Date {
  return new Date(Date.now() + minutes * MINUTE);
}

function configStub(
  overrides: Partial<Record<string, unknown>> = {},
): AppConfigService {
  return {
    zohoAccountsBaseUrl: ACCOUNTS_HOST,
    zohoClientId: CLIENT_ID,
    zohoClientSecret: CLIENT_SECRET,
    zohoMailRefreshToken: MAIL_REFRESH,
    zohoDeskRefreshToken: DESK_REFRESH,
    tokenEncryptionKey: ENCRYPTION_KEY,
    zohoHttpTimeoutMs: 15000,
    ...overrides,
  } as unknown as AppConfigService;
}

interface RepoStub {
  get: jest.Mock<Promise<StoredToken | null>, [ZohoService]>;
  save: jest.Mock<Promise<void>, [ZohoService, StoredToken]>;
  clear: jest.Mock<Promise<void>, [ZohoService]>;
  store: Map<ZohoService, StoredToken>;
}

function repoStub(): RepoStub {
  const store = new Map<ZohoService, StoredToken>();
  return {
    store,
    get: jest.fn((service: ZohoService): Promise<StoredToken | null> =>
      Promise.resolve(store.get(service) ?? null),
    ),
    save: jest.fn((service: ZohoService, token: StoredToken): Promise<void> => {
      store.set(service, token);
      return Promise.resolve();
    }),
    clear: jest.fn((service: ZohoService): Promise<void> => {
      store.delete(service);
      return Promise.resolve();
    }),
  };
}

interface Harness {
  service: ZohoAuthService;
  repo: RepoStub;
  cipher: TokenCipher;
}

async function createHarness(
  configOverrides: Partial<Record<string, unknown>> = {},
): Promise<Harness> {
  const config = configStub(configOverrides);
  const repo = repoStub();

  const moduleRef = await Test.createTestingModule({
    providers: [
      ZohoAuthService,
      TokenCipher,
      { provide: AppConfigService, useValue: config },
      { provide: OAuthTokenRepository, useValue: repo },
    ],
  }).compile();

  return {
    service: moduleRef.get(ZohoAuthService),
    repo,
    cipher: moduleRef.get(TokenCipher),
  };
}

/** Το nock δίνει urlencoded body ως string· τα JSON ως object. */
function parseBody(body: unknown): Record<string, string> {
  if (typeof body === 'string') {
    return Object.fromEntries(new URLSearchParams(body));
  }
  return body as Record<string, string>;
}

const ACCESS_BY_REFRESH: Record<string, string> = {
  [MAIL_REFRESH]: 'access-token-MAIL',
  [DESK_REFRESH]: 'access-token-DESK',
};

interface RefreshMockOptions {
  times?: number;
  delayMs?: number;
  expiresIn?: number;
  onlyFor?: string;
  status?: number;
  reply?: unknown;
}

/**
 * Στήνει mock του `POST /oauth/v2/token` και επιστρέφει τον πίνακα των
 * bodies που πραγματικά έφτασαν — αυτός είναι ο μετρητής HTTP κλήσεων.
 */
function mockRefresh(
  options: RefreshMockOptions = {},
): Record<string, string>[] {
  const calls: Record<string, string>[] = [];
  const expiresIn = options.expiresIn ?? 3600;
  const status = options.status ?? 200;

  const interceptor = nock(ACCOUNTS_HOST).post(
    TOKEN_PATH,
    (body: unknown) =>
      options.onlyFor === undefined ||
      parseBody(body).refresh_token === options.onlyFor,
  );

  interceptor.times(options.times ?? 1);
  if (options.delayMs !== undefined) {
    interceptor.delay(options.delayMs);
  }

  interceptor.reply(status, (_uri: string, requestBody: unknown) => {
    const parsed = parseBody(requestBody);
    calls.push(parsed);
    if (options.reply !== undefined) {
      return options.reply;
    }
    return {
      access_token: ACCESS_BY_REFRESH[parsed.refresh_token] ?? 'access-unknown',
      expires_in: expiresIn,
      api_domain: 'https://www.zohoapis.com',
      token_type: 'Bearer',
    };
  });

  return calls;
}

beforeAll(() => {
  nock.disableNetConnect();
});

afterAll(() => {
  nock.enableNetConnect();
  nock.restore();
});

afterEach(() => {
  nock.abortPendingRequests();
  nock.cleanAll();
  jest.restoreAllMocks();
});

describe('ZohoAuthService.getAccessToken', () => {
  it('ανανεώνει το token όταν δεν υπάρχει τίποτα σε cache ούτε στη Mongo', async () => {
    const { service } = await createHarness();
    const calls = mockRefresh();

    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(calls).toHaveLength(1);
  });

  it('στέλνει grant_type, client_id και client_secret στο σώμα του refresh', async () => {
    const { service } = await createHarness();
    const calls = mockRefresh();

    await service.getAccessToken('MAIL');

    expect(calls[0]).toMatchObject({
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
  });

  it('στέλνει το refresh token του MAIL όταν ζητείται token για MAIL', async () => {
    const { service } = await createHarness();
    const calls = mockRefresh();

    await service.getAccessToken('MAIL');

    expect(calls[0].refresh_token).toBe(MAIL_REFRESH);
  });

  it('στέλνει το refresh token του DESK όταν ζητείται token για DESK', async () => {
    const { service } = await createHarness();
    const calls = mockRefresh();

    await service.getAccessToken('DESK');

    expect(calls[0].refresh_token).toBe(DESK_REFRESH);
  });

  it('επιστρέφει το token από την in-memory cache χωρίς δεύτερη HTTP κλήση', async () => {
    const { service, repo } = await createHarness();
    const calls = mockRefresh();

    await service.getAccessToken('MAIL');
    repo.get.mockClear();

    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(calls).toHaveLength(1);
    expect(repo.get).not.toHaveBeenCalled();
  });

  it('κάνει ακριβώς ένα refresh request για 10 ταυτόχρονες κλήσεις του ίδιου service', async () => {
    const { service, repo } = await createHarness();
    // Η καθυστέρηση εγγυάται ότι και οι 10 κλήσεις είναι in-flight μαζί:
    // χωρίς αυτήν η πρώτη θα τελείωνε πριν καν ξεκινήσουν οι υπόλοιπες
    // και το test δεν θα απεδείκνυε τίποτα για το mutex.
    const calls = mockRefresh({ delayMs: 60 });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.getAccessToken('MAIL')),
    );

    expect(results).toEqual(
      Array.from({ length: 10 }, () => 'access-token-MAIL'),
    );
    expect(calls).toHaveLength(1);
    expect(repo.get).toHaveBeenCalledTimes(1);
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it('κάνει δύο ανεξάρτητα refresh requests όταν ζητούνται ταυτόχρονα MAIL και DESK', async () => {
    const { service } = await createHarness();
    const mailCalls = mockRefresh({ onlyFor: MAIL_REFRESH, delayMs: 120 });
    const deskCalls = mockRefresh({ onlyFor: DESK_REFRESH, delayMs: 0 });

    const finished: ZohoService[] = [];
    const mail = service
      .getAccessToken('MAIL')
      .then((token) => (finished.push('MAIL'), token));
    const desk = service
      .getAccessToken('DESK')
      .then((token) => (finished.push('DESK'), token));

    await expect(Promise.all([mail, desk])).resolves.toEqual([
      'access-token-MAIL',
      'access-token-DESK',
    ]);
    expect(mailCalls).toHaveLength(1);
    expect(deskCalls).toHaveLength(1);
    // Το DESK δεν περίμενε το αργό refresh του MAIL.
    expect(finished).toEqual(['DESK', 'MAIL']);
  });

  it('χρησιμοποιεί έγκυρο token της Mongo χωρίς καμία HTTP κλήση', async () => {
    const { service, repo, cipher } = await createHarness();
    repo.store.set('MAIL', {
      accessToken: cipher.encrypt('mongo-token'),
      expiresAt: inMinutes(30),
    });
    const calls = mockRefresh();

    await expect(service.getAccessToken('MAIL')).resolves.toBe('mongo-token');
    expect(calls).toHaveLength(0);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('δεν ξαναδιαβάζει τη Mongo μετά το πρώτο επιτυχημένο fallback', async () => {
    const { service, repo, cipher } = await createHarness();
    repo.store.set('MAIL', {
      accessToken: cipher.encrypt('mongo-token'),
      expiresAt: inMinutes(30),
    });

    await service.getAccessToken('MAIL');
    await service.getAccessToken('MAIL');

    expect(repo.get).toHaveBeenCalledTimes(1);
  });

  it('ανανεώνει token της Mongo που λήγει σε 3 λεπτά', async () => {
    const { service, repo, cipher } = await createHarness();
    repo.store.set('MAIL', {
      accessToken: cipher.encrypt('σχεδόν-ληγμένο'),
      expiresAt: inMinutes(3),
    });
    const calls = mockRefresh();

    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(calls).toHaveLength(1);
  });

  it('ανανεώνει το cached token που λήγει σε 3 λεπτά, όχι αυτό που λήγει σε 30', async () => {
    const { service, repo, cipher } = await createHarness();
    repo.store.set('MAIL', {
      accessToken: cipher.encrypt('cached-token'),
      expiresAt: inMinutes(3),
    });
    const calls = mockRefresh({ expiresIn: 1800, times: 1 });

    await service.getAccessToken('MAIL'); // refresh — λήγει σε 30'
    await service.getAccessToken('MAIL'); // από cache, χωρίς νέο refresh

    expect(calls).toHaveLength(1);
  });

  it('κάνει refresh όταν το αποθηκευμένο token δεν αποκρυπτογραφείται', async () => {
    // Ρεαλιστικό σενάριο rotation κλειδιού: το payload στη Mongo έχει
    // γραφτεί με άλλο κλειδί. Δεν σκάμε — το θεωρούμε ανύπαρκτο.
    const { service, repo } = await createHarness();
    const otherCipher = new TokenCipher(
      configStub({ tokenEncryptionKey: 'f'.repeat(64) }),
    );
    repo.store.set('MAIL', {
      accessToken: otherCipher.encrypt('token-με-παλιό-κλειδί'),
      expiresAt: inMinutes(45),
    });
    const calls = mockRefresh();

    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(calls).toHaveLength(1);
  });

  it('αποθηκεύει το νέο access token κρυπτογραφημένο, ποτέ σε καθαρό κείμενο', async () => {
    const { service, repo, cipher } = await createHarness();
    mockRefresh();

    await service.getAccessToken('MAIL');

    expect(repo.save).toHaveBeenCalledTimes(1);
    const [savedService, saved] = repo.save.mock.calls[0];
    expect(savedService).toBe('MAIL');
    expect(saved.accessToken).not.toContain('access-token-MAIL');
    expect(cipher.decrypt(saved.accessToken)).toBe('access-token-MAIL');
  });

  it('αποθηκεύει την πραγματική λήξη (expires_in), όχι τη μειωμένη κατά 5 λεπτά', async () => {
    const { service, repo } = await createHarness();
    mockRefresh({ expiresIn: 3600 });
    const before = Date.now();

    await service.getAccessToken('MAIL');

    const saved = repo.save.mock.calls[0][1];
    expect(saved.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 3600_000);
    expect(saved.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 3600_000,
    );
  });

  it('δεν αποθηκεύει ποτέ refresh token στη Mongo', async () => {
    const { service, repo } = await createHarness();
    mockRefresh();

    await service.getAccessToken('MAIL');

    const serialized = JSON.stringify(repo.save.mock.calls);
    expect(serialized).not.toContain(MAIL_REFRESH);
    expect(serialized).not.toContain(DESK_REFRESH);
  });

  it('πετά σφάλμα όταν το Zoho απαντά χωρίς access_token', async () => {
    const { service } = await createHarness();
    mockRefresh({ reply: { error: 'invalid_client' } });

    await expect(service.getAccessToken('MAIL')).rejects.toBeInstanceOf(
      ZohoAuthError,
    );
  });

  it('πετά σφάλμα σε HTTP 400 από το Zoho', async () => {
    const { service } = await createHarness();
    mockRefresh({ status: 400, reply: { error: 'invalid_code' } });

    await expect(service.getAccessToken('MAIL')).rejects.toBeInstanceOf(
      ZohoAuthError,
    );
  });

  it('ξεκλειδώνει το mutex μετά από αποτυχία και η επόμενη κλήση ξαναπροσπαθεί', async () => {
    const { service } = await createHarness();
    mockRefresh({ status: 500, reply: { error: 'server_error' } });

    await expect(service.getAccessToken('MAIL')).rejects.toBeInstanceOf(
      ZohoAuthError,
    );

    const retryCalls = mockRefresh();
    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(retryCalls).toHaveLength(1);
  });

  it('δίνει το ίδιο σφάλμα σε όλους τους ταυτόχρονους καλούντες', async () => {
    const { service } = await createHarness();
    mockRefresh({ status: 400, delayMs: 30, reply: { error: 'invalid_code' } });

    const results = await Promise.allSettled([
      service.getAccessToken('MAIL'),
      service.getAccessToken('MAIL'),
      service.getAccessToken('MAIL'),
    ]);

    expect(results.map((r) => r.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
  });

  it('δεν λογγάρει ποτέ access token, refresh token ή client secret', async () => {
    const logged: unknown[] = [];
    for (const method of [
      'log',
      'debug',
      'verbose',
      'warn',
      'error',
      'fatal',
    ] as const) {
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => {
          logged.push(...args);
        });
    }

    const { service, repo } = await createHarness();
    // Διαδρομή 1: αποτυχία αποκρυπτογράφησης (warn path).
    const otherCipher = new TokenCipher(
      configStub({ tokenEncryptionKey: 'f'.repeat(64) }),
    );
    repo.store.set('MAIL', {
      accessToken: otherCipher.encrypt('παλιό'),
      expiresAt: inMinutes(45),
    });
    mockRefresh();
    await service.getAccessToken('MAIL');

    // Διαδρομή 2: αποτυχία refresh (error path).
    await service.invalidate('MAIL');
    mockRefresh({ status: 401, reply: { error: 'invalid_client' } });
    await expect(service.getAccessToken('MAIL')).rejects.toBeInstanceOf(
      ZohoAuthError,
    );

    const dump = logged
      .map((entry) =>
        entry instanceof Error
          ? `${entry.message} ${entry.stack ?? ''}`
          : typeof entry === 'string'
            ? entry
            : JSON.stringify(entry),
      )
      .join(' | ');

    expect(dump).not.toContain('access-token-MAIL');
    expect(dump).not.toContain(MAIL_REFRESH);
    expect(dump).not.toContain(DESK_REFRESH);
    expect(dump).not.toContain(CLIENT_SECRET);
  });

  it('δεν βάζει token μέσα στο μήνυμα του σφάλματος', async () => {
    const { service } = await createHarness();
    mockRefresh({
      status: 400,
      reply: { error: 'invalid_client', refresh_token: MAIL_REFRESH },
    });

    const error = await service
      .getAccessToken('MAIL')
      .then(() => null)
      .catch((thrown: unknown) => thrown as Error);

    expect(error).toBeInstanceOf(ZohoAuthError);
    expect(error?.message).not.toContain(MAIL_REFRESH);
    expect(error?.message).not.toContain(CLIENT_SECRET);
  });
});

describe('ZohoAuthService.invalidate', () => {
  it('καθαρίζει cache και Mongo μόνο του MAIL, χωρίς να αγγίξει το DESK', async () => {
    const { service, repo } = await createHarness();
    mockRefresh({ onlyFor: MAIL_REFRESH, times: 2 });
    mockRefresh({ onlyFor: DESK_REFRESH });

    await service.getAccessToken('MAIL');
    await service.getAccessToken('DESK');

    await service.invalidate('MAIL');

    expect(repo.clear).toHaveBeenCalledTimes(1);
    expect(repo.clear).toHaveBeenCalledWith('MAIL');
    expect(repo.store.has('DESK')).toBe(true);

    repo.get.mockClear();
    // Το DESK εξυπηρετείται ακόμη από το cache του — καμία επιπλέον κλήση.
    await expect(service.getAccessToken('DESK')).resolves.toBe(
      'access-token-DESK',
    );
    expect(repo.get).not.toHaveBeenCalled();

    // Το MAIL ξαναζητά token από το Zoho.
    await expect(service.getAccessToken('MAIL')).resolves.toBe(
      'access-token-MAIL',
    );
    expect(repo.get).toHaveBeenCalledWith('MAIL');
  });
});
