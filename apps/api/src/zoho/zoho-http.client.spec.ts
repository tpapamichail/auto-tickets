import { Logger } from '@nestjs/common';
import nock from 'nock';

import { ZohoApiError } from '../common/errors/domain-errors';
import { AppConfigService } from '../config/app-config.service';
import { ZohoAuthError, ZohoAuthService } from './auth/zoho-auth.service';
import {
  ZohoHttpClient,
  ZohoHttpClientConfig,
  ZohoHttpClientFactory,
  ZohoTokenProvider,
} from './zoho-http.client';

const MAIL_HOST = 'https://mail.zoho.test';
const DESK_HOST = 'https://desk.zoho.test';
const PATH = '/api/accounts/A1/messages/view';

/**
 * ΧΡΟΝΟΣ ΣΤΑ TESTS: κανένα πραγματικό backoff. Το `sleep` δίνεται ως
 * stub που **καταγράφει** την καθυστέρηση και επιστρέφει αμέσως, οπότε
 * 5 προσπάθειες με exponential backoff κοστίζουν 0ms πραγματικού χρόνου
 * και ταυτόχρονα οι καθυστερήσεις γίνονται παρατηρήσιμες (`delays`).
 * Αντίστοιχα το `random` είναι σταθερό, ώστε το jitter να μη μετατρέπει
 * τα tests σε λοταρία. Fake timers δεν χρειάζονται πουθενά.
 */
interface AuthStub extends ZohoTokenProvider {
  getAccessToken: jest.Mock<Promise<string>, [service: string]>;
  invalidate: jest.Mock<Promise<void>, [service: string]>;
}

function authStub(): AuthStub {
  let generation = 1;

  const stub: AuthStub = {
    getAccessToken: jest.fn(() => Promise.resolve(`TOKEN-${generation}`)),
    invalidate: jest.fn(() => {
      generation += 1;
      return Promise.resolve();
    }),
  } as unknown as AuthStub;

  return stub;
}

interface Harness {
  client: ZohoHttpClient;
  auth: AuthStub;
  /** Οι καθυστερήσεις που ζητήθηκαν, με τη σειρά. */
  delays: number[];
}

function createClient(overrides: Partial<ZohoHttpClientConfig> = {}): Harness {
  const delays: number[] = [];
  const auth = authStub();
  const client = new ZohoHttpClient(auth, {
    service: 'MAIL',
    baseUrl: MAIL_HOST,
    timeoutMs: 500,
    random: () => 0,
    sleep: (ms: number) => {
      delays.push(ms);
      return Promise.resolve();
    },
    ...overrides,
  });

  return { client, auth, delays };
}

type Reply = [number, unknown?];

interface Sequence {
  /** Πόσες HTTP κλήσεις έφτασαν όντως στον server. */
  count(): number;
}

/**
 * Στήνει έναν interceptor που απαντά με τη σειρά που δόθηκε και μετρά
 * τις κλήσεις. Δηλώνονται περισσότερα «γεμίσματα» απ' όσα χρειάζονται,
 * ώστε μια περιττή επανάληψη του client να **φαίνεται** στον μετρητή
 * αντί να πέφτει σε σφάλμα «no match».
 */
function sequence(
  replies: Reply[],
  options: {
    host?: string;
    path?: string;
    method?: 'get' | 'post' | 'put';
    query?: boolean;
  } = {},
): Sequence {
  const {
    host = MAIL_HOST,
    path = PATH,
    method = 'get',
    query = false,
  } = options;
  let index = 0;

  let interceptor = nock(host)[method](path);
  if (query) {
    interceptor = nock(host)[method](path).query(true);
  }

  interceptor.times(replies.length + 3).reply(() => {
    const reply = replies[index] ?? [599, { extra: 'call' }];
    index += 1;
    return reply as [number, unknown];
  });

  return { count: () => index };
}

beforeAll(() => {
  nock.disableNetConnect();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterAll(() => {
  nock.enableNetConnect();
  jest.restoreAllMocks();
});

afterEach(() => {
  nock.cleanAll();
});

describe('ZohoHttpClient — αίτημα', () => {
  it('στέλνει το access token του service ως Zoho-oauthtoken', async () => {
    nock(MAIL_HOST, {
      reqheaders: { authorization: 'Zoho-oauthtoken TOKEN-1' },
    })
      .get(PATH)
      .reply(200, { ok: true });

    const { client } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
  });

  it('προσθέτει τα σταθερά extra headers του client σε κάθε κλήση', async () => {
    let calls = 0;
    nock(DESK_HOST, { reqheaders: { orgId: 'ORG-42' } })
      .get(PATH)
      .times(2)
      .reply(() => {
        calls += 1;
        return calls === 1 ? [429, {}] : [200, { ok: true }];
      });

    const { client } = createClient({
      service: 'DESK',
      baseUrl: DESK_HOST,
      extraHeaders: { orgId: 'ORG-42' },
    });

    // Και στην επανάληψη μετά το 429 το orgId πρέπει να ταξιδεύει μαζί,
    // αλλιώς το Desk απαντά 401 που μοιάζει με πρόβλημα token.
    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(calls).toBe(2);
  });

  it('σειριοποιεί τα query params και παραλείπει όσα είναι undefined', async () => {
    nock(MAIL_HOST)
      .get(PATH)
      .query({ folderId: 'F1', start: '1', limit: '50' })
      .reply(200, { ok: true });

    const { client } = createClient();

    await expect(
      client.json({
        method: 'GET',
        path: PATH,
        query: { folderId: 'F1', start: 1, limit: 50, cursor: undefined },
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('στέλνει το σώμα ως JSON με το ανάλογο Content-Type', async () => {
    nock(DESK_HOST, { reqheaders: { 'content-type': /application\/json/ } })
      .post('/api/v1/tickets', { subject: 'Θέμα', tags: ['SUPPORT'] })
      .reply(201, { id: 'T1' });

    const { client } = createClient({
      service: 'DESK',
      baseUrl: DESK_HOST,
    });

    await expect(
      client.json({
        method: 'POST',
        path: '/api/v1/tickets',
        body: { subject: 'Θέμα', tags: ['SUPPORT'] },
      }),
    ).resolves.toEqual({ id: 'T1' });
  });

  it('ενώνει σωστά base url με trailing slash και path', async () => {
    nock(MAIL_HOST).get(PATH).reply(200, { ok: true });

    const { client } = createClient({ baseUrl: `${MAIL_HOST}/` });

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
  });
});

/**
 * Το σώμα του αιτήματος όπως έφτασε στον server, αυτούσιο. Για JSON αρκεί ο
 * body matcher του nock· για multipart όχι — χρειάζεται το raw κείμενο με τα
 * boundaries και τις κεφαλίδες κάθε part.
 */
function rawRequestBody(context: { req: unknown }): string {
  const { requestBodyBuffers } = context.req as {
    requestBodyBuffers?: Buffer[];
  };
  return Buffer.concat(requestBodyBuffers ?? []).toString('utf8');
}

function formWith(content: string, filename = 'a.txt'): FormData {
  const form = new FormData();
  form.append('file', new Blob([content], { type: 'text/plain' }), filename);
  return form;
}

const ATTACHMENTS_PATH = '/api/v1/tickets/T1/attachments';

describe('ZohoHttpClient — multipart', () => {
  it('στέλνει FormData ως multipart και αφήνει το fetch να ορίσει το boundary', async () => {
    let contentType = '';
    let body = '';
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        contentType = String(this.req.headers['content-type']);
        body = rawRequestBody(this);
        return [200, { id: 'A1' }];
      });

    const { client } = createClient({ service: 'DESK', baseUrl: DESK_HOST });

    await expect(
      client.json({
        method: 'POST',
        path: ATTACHMENTS_PATH,
        body: formWith('ΠΕΡΙΕΧΟΜΕΝΟ ΑΡΧΕΙΟΥ'),
      }),
    ).resolves.toEqual({ id: 'A1' });

    // Χωρίς boundary ο server δεν μπορεί να διαβάσει το σώμα — και το
    // boundary το ξέρει μόνο το fetch, οπότε το Content-Type δεν το γράφουμε.
    expect(contentType).toMatch(/^multipart\/form-data; boundary=.+/);
    expect(contentType).not.toContain('application/json');
    expect(body).toContain('name="file"; filename="a.txt"');
    expect(body).toContain('ΠΕΡΙΕΧΟΜΕΝΟ ΑΡΧΕΙΟΥ');
  });

  it('αγνοεί χειροκίνητο Content-Type του caller όταν το σώμα είναι FormData', async () => {
    let contentType = '';
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        contentType = String(this.req.headers['content-type']);
        return [200, { id: 'A1' }];
      });

    const { client } = createClient({
      service: 'DESK',
      baseUrl: DESK_HOST,
      extraHeaders: { 'Content-Type': 'application/json' },
    });

    await client.json({
      method: 'POST',
      path: ATTACHMENTS_PATH,
      body: formWith('X'),
      headers: { 'content-type': 'multipart/form-data' },
    });

    expect(contentType).toMatch(/^multipart\/form-data; boundary=.+/);
  });

  it('ξαναστέλνει το ίδιο περιεχόμενο στην επανάληψη μετά από 429 — ποτέ άδειο σώμα', async () => {
    const bodies: string[] = [];
    let call = 0;
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .times(2)
      .reply(function reply() {
        bodies.push(rawRequestBody(this));
        call += 1;
        return call === 1
          ? [429, { message: 'rate limited' }]
          : [200, { id: 'A1' }];
      });

    const { client } = createClient({ service: 'DESK', baseUrl: DESK_HOST });

    await expect(
      client.json({
        method: 'POST',
        path: ATTACHMENTS_PATH,
        body: formWith('ΤΟ ΙΔΙΟ ΠΕΡΙΕΧΟΜΕΝΟ'),
      }),
    ).resolves.toEqual({ id: 'A1' });

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain('name="file"; filename="a.txt"');
      expect(body).toContain('ΤΟ ΙΔΙΟ ΠΕΡΙΕΧΟΜΕΝΟ');
    }
  });

  it('αφήνει ανέπαφο το μονοπάτι JSON — σώμα object παραμένει application/json', async () => {
    let contentType = '';
    let body = '';
    nock(DESK_HOST)
      .post('/api/v1/tickets')
      .reply(function reply() {
        contentType = String(this.req.headers['content-type']);
        body = rawRequestBody(this);
        return [201, { id: 'T1' }];
      });

    const { client } = createClient({ service: 'DESK', baseUrl: DESK_HOST });

    await client.json({
      method: 'POST',
      path: '/api/v1/tickets',
      body: { subject: 'Θέμα' },
    });

    expect(contentType).toContain('application/json');
    expect(body).toBe('{"subject":"Θέμα"}');
  });
});

describe('ZohoHttpClient — 429 και 5xx', () => {
  it('ξαναδοκιμάζει μετά από 429 και επιστρέφει το αποτέλεσμα της τρίτης προσπάθειας', async () => {
    const seq = sequence([
      [429, {}],
      [429, {}],
      [200, { ok: true }],
    ]);
    const { client, delays } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(seq.count()).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it('ξαναδοκιμάζει με τον ίδιο τρόπο και στα 5xx', async () => {
    const seq = sequence([
      [503, {}],
      [200, { ok: true }],
    ]);
    const { client, delays } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(seq.count()).toBe(2);
    expect(delays).toEqual([100]);
  });

  it('εφαρμόζει jitter στις καθυστερήσεις αντί για σταθερούς χρόνους', async () => {
    const seq = sequence([
      [429, {}],
      [429, {}],
      [200, { ok: true }],
    ]);
    const { client, delays } = createClient({ random: () => 0.5 });

    await client.json({ method: 'GET', path: PATH });

    expect(seq.count()).toBe(3);
    // Με random=0.5 το equal jitter δίνει 0.75 του παραθύρου, όχι το μισό.
    expect(delays).toEqual([150, 300]);
  });

  it('σέβεται το Retry-After του server όταν υπάρχει', async () => {
    nock(MAIL_HOST)
      .get(PATH)
      .reply(429, {}, { 'retry-after': '3' })
      .get(PATH)
      .reply(200, { ok: true });

    const { client, delays } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(delays).toEqual([3000]);
  });

  it('μετά από πέντε συνεχόμενα 429 πετά ZohoApiError και σταματά', async () => {
    const seq = sequence([
      [429, {}],
      [429, {}],
      [429, {}],
      [429, {}],
      [429, {}],
    ]);
    const { client, delays } = createClient();

    const error = await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({
      service: 'MAIL',
      method: 'GET',
      endpoint: PATH,
      status: 429,
      attempts: 5,
    });
    expect(seq.count()).toBe(5);
    expect(delays).toEqual([100, 200, 400, 800]);
  });
});

describe('ZohoHttpClient — 401', () => {
  it('ακυρώνει το token και ξαναδοκιμάζει ακριβώς μία φορά με νέο token', async () => {
    nock(MAIL_HOST, {
      reqheaders: { authorization: 'Zoho-oauthtoken TOKEN-1' },
    })
      .get(PATH)
      .reply(401, {});
    nock(MAIL_HOST, {
      reqheaders: { authorization: 'Zoho-oauthtoken TOKEN-2' },
    })
      .get(PATH)
      .reply(200, { ok: true });

    const { client, auth, delays } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(auth.invalidate).toHaveBeenCalledTimes(1);
    expect(auth.invalidate).toHaveBeenCalledWith('MAIL');
    // Το token ανανεώθηκε — δεν έχει νόημα να περιμένουμε πριν ξαναδοκιμάσουμε.
    expect(delays).toEqual([]);
  });

  it('σε δεύτερο συνεχόμενο 401 πετά ZohoApiError χωρίς να μπει σε βρόχο', async () => {
    const seq = sequence([
      [401, {}],
      [401, {}],
      [401, {}],
    ]);
    const { client, auth } = createClient();

    const error = await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({ status: 401, attempts: 2 });
    expect(seq.count()).toBe(2);
    expect(auth.invalidate).toHaveBeenCalledTimes(1);
  });

  it('ακυρώνει μόνο το token του δικού του service', async () => {
    sequence([
      [401, {}],
      [401, {}],
    ]);
    const { client, auth } = createClient({
      service: 'DESK',
      baseUrl: MAIL_HOST,
    });

    await client.json({ method: 'GET', path: PATH }).catch(() => undefined);

    expect(auth.invalidate).toHaveBeenCalledWith('DESK');
    expect(auth.invalidate).not.toHaveBeenCalledWith('MAIL');
  });
});

describe('ZohoHttpClient — συνδυασμός 401 και 429', () => {
  it('το 401 δεν μηδενίζει ούτε προχωρά τον μετρητή του backoff', async () => {
    const seq = sequence([
      [429, {}],
      [429, {}],
      [401, {}],
      [200, { ok: true }],
    ]);
    const { client, auth, delays } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(seq.count()).toBe(4);
    expect(auth.invalidate).toHaveBeenCalledTimes(1);
    // Δύο backoff — το ενδιάμεσο 401 δεν πρόσθεσε ούτε αφαίρεσε αναμονή.
    expect(delays).toEqual([100, 200]);
  });

  it('το όριο των πέντε προσπαθειών είναι συνολικό, ανεξάρτητα από το είδος του σφάλματος', async () => {
    const seq = sequence([
      [429, {}],
      [429, {}],
      [401, {}],
      [429, {}],
      [429, {}],
      [200, { ok: true }],
    ]);
    const { client, delays } = createClient();

    const error = await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({ status: 429, attempts: 5 });
    expect(seq.count()).toBe(5);
    expect(delays).toEqual([100, 200, 400]);
  });
});

describe('ZohoHttpClient — 4xx χωρίς επανάληψη', () => {
  it('δεν ξαναδοκιμάζει σε 400', async () => {
    const seq = sequence([
      [400, {}],
      [200, { ok: true }],
    ]);
    const { client, delays } = createClient();

    const error = await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({ status: 400, attempts: 1 });
    expect(seq.count()).toBe(1);
    expect(delays).toEqual([]);
  });

  it('δεν ξαναδοκιμάζει σε 404', async () => {
    const seq = sequence([
      [404, {}],
      [200, { ok: true }],
    ]);
    const { client } = createClient();

    await expect(client.json({ method: 'GET', path: PATH })).rejects.toThrow(
      ZohoApiError,
    );
    expect(seq.count()).toBe(1);
  });
});

describe('ZohoHttpClient — μορφές απάντησης', () => {
  it('επιστρέφει το σώμα αυτούσιο ως κείμενο, χωρίς JSON parsing', async () => {
    const rfc822 = 'From: a@b.gr\r\nSubject: Θέμα\r\n\r\nΣώμα μηνύματος\r\n';
    nock(MAIL_HOST)
      .get(PATH)
      .reply(200, rfc822, { 'content-type': 'message/rfc822' });

    const { client } = createClient();

    await expect(client.text({ method: 'GET', path: PATH })).resolves.toBe(
      rfc822,
    );
  });

  it('επιστρέφει null όταν το ζητούμενο δεν βρεθεί (404)', async () => {
    const seq = sequence([[404, {}]]);
    const { client } = createClient();

    await expect(
      client.jsonOrNull({ method: 'GET', path: PATH }),
    ).resolves.toBeNull();
    expect(seq.count()).toBe(1);
  });

  it('επιστρέφει null όταν η απάντηση είναι κενή (204 ή κενό σώμα)', async () => {
    nock(MAIL_HOST).get(PATH).reply(204);

    const { client } = createClient();

    await expect(
      client.jsonOrNull({ method: 'GET', path: PATH }),
    ).resolves.toBeNull();
  });

  it('δεν καταπίνει τα υπόλοιπα σφάλματα στο jsonOrNull', async () => {
    sequence([[400, {}]]);
    const { client } = createClient();

    await expect(
      client.jsonOrNull({ method: 'GET', path: PATH }),
    ).rejects.toThrow(ZohoApiError);
  });

  it('ολοκληρώνεται χωρίς τιμή όταν το αίτημα δεν επιστρέφει σώμα', async () => {
    nock(MAIL_HOST).put('/api/accounts/A1/updatemessage').reply(200, '');

    const { client } = createClient();

    await expect(
      client.send({
        method: 'PUT',
        path: '/api/accounts/A1/updatemessage',
        body: { mode: 'moveMessage' },
      }),
    ).resolves.toBeUndefined();
  });

  it('δίνει πρόσβαση σε status και σώμα όταν ο caller θέλει να αποφασίσει μόνος του', async () => {
    nock(MAIL_HOST).get(PATH).reply(404, 'δεν υπάρχει');

    const { client } = createClient();

    await expect(
      client.raw({ method: 'GET', path: PATH, allowStatuses: [404] }),
    ).resolves.toEqual({ status: 404, body: 'δεν υπάρχει' });
  });

  it('πετά ZohoApiError όταν το σώμα δεν είναι έγκυρο JSON', async () => {
    nock(MAIL_HOST).get(PATH).reply(200, '<html>maintenance</html>');

    const { client } = createClient();

    const error = await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect((error as ZohoApiError).message).not.toContain('maintenance');
  });
});

describe('ZohoHttpClient — timeout και δίκτυο', () => {
  it('κόβει το αίτημα στο timeout και ξαναδοκιμάζει τα idempotent', async () => {
    nock(MAIL_HOST).get(PATH).delay(200).reply(200, { late: true });
    nock(MAIL_HOST).get(PATH).reply(200, { ok: true });

    const { client, delays } = createClient({ timeoutMs: 30 });

    await expect(client.json({ method: 'GET', path: PATH })).resolves.toEqual({
      ok: true,
    });
    expect(delays).toEqual([100]);
  });

  it('δεν ξαναστέλνει POST που δεν πήρε ποτέ απάντηση', async () => {
    let calls = 0;
    nock(DESK_HOST)
      .post('/api/v1/tickets')
      .times(3)
      .delay(200)
      .reply(() => {
        calls += 1;
        return [201, { id: 'T1' }];
      });

    const { client } = createClient({
      service: 'DESK',
      baseUrl: DESK_HOST,
      timeoutMs: 30,
    });

    const error = await client
      .json({ method: 'POST', path: '/api/v1/tickets', body: { a: 1 } })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({ status: null, attempts: 1 });
    expect(calls).toBe(1);
  });

  it('ξαναστέλνει POST χωρίς απάντηση μόνο αν ο caller το δηλώσει idempotent', async () => {
    nock(DESK_HOST).post('/api/v1/search').delay(200).reply(200, {});
    nock(DESK_HOST).post('/api/v1/search').reply(200, { ok: true });

    const { client } = createClient({
      service: 'DESK',
      baseUrl: DESK_HOST,
      timeoutMs: 30,
    });

    await expect(
      client.json({
        method: 'POST',
        path: '/api/v1/search',
        body: {},
        idempotent: true,
      }),
    ).resolves.toEqual({ ok: true });
  });
});

describe('ZohoHttpClient — διαρροές', () => {
  it('δεν βάζει token, headers ή σώμα απάντησης στο μήνυμα σφάλματος', async () => {
    const leak = {
      access_token: '1000.aaaabbbbccccdddd.eeeeffff',
      details: 'internal stack trace of the server',
    };
    sequence([
      [500, leak],
      [500, leak],
      [500, leak],
      [500, leak],
      [500, leak],
    ]);
    const { client } = createClient();

    const error = (await client
      .json({ method: 'GET', path: PATH })
      .catch((caught: unknown) => caught)) as ZohoApiError;

    const serialized = `${error.message} ${String(error)} ${JSON.stringify(error)}`;
    expect(serialized).not.toContain('1000.aaaabbbbccccdddd.eeeeffff');
    expect(serialized).not.toContain('access_token');
    expect(serialized).not.toContain('internal stack trace');
    expect(serialized).not.toContain('TOKEN-1');
    expect(error.message).toContain('HTTP 500');
    expect(error.message).toContain(PATH);
  });

  it('δεν κρατά το query string στο endpoint του σφάλματος', async () => {
    sequence([[400, {}]], { path: '/api/v1/contacts/search', query: true });
    const { client } = createClient();

    const error = (await client
      .json({
        method: 'GET',
        path: '/api/v1/contacts/search',
        query: { email: 'pelatis@example.gr' },
      })
      .catch((caught: unknown) => caught)) as ZohoApiError;

    expect(error.endpoint).toBe('/api/v1/contacts/search');
    expect(error.message).not.toContain('pelatis@example.gr');
  });
});

describe('ZohoApiError', () => {
  it('περιγράφει service, method, endpoint, status και προσπάθειες', () => {
    const error = new ZohoApiError({
      service: 'DESK',
      method: 'POST',
      endpoint: '/api/v1/tickets',
      status: 429,
      attempts: 5,
    });

    expect(error.message).toBe(
      'Η κλήση DESK POST /api/v1/tickets απέτυχε: HTTP 429 — 5 προσπάθειες.',
    );
    expect(error.name).toBe('ZohoApiError');
    expect(error).toBeInstanceOf(Error);
  });

  it('αγνοεί αιτία που μοιάζει με token ή με σώμα απάντησης', () => {
    const error = new ZohoApiError({
      service: 'MAIL',
      method: 'GET',
      endpoint: '/api/x',
      status: 500,
      attempts: 1,
      reason: '{"access_token":"1000.aaa.bbb"}',
    });

    expect(error.reason).toBeUndefined();
    expect(error.message).not.toContain('1000.aaa.bbb');
  });

  it('κρατά σύντομη αιτία σε απλό κείμενο', () => {
    const error = new ZohoApiError({
      service: 'MAIL',
      method: 'GET',
      endpoint: '/api/x',
      status: null,
      attempts: 1,
      reason: 'λήξη χρονικού ορίου',
    });

    expect(error.message).toContain('λήξη χρονικού ορίου');
    expect(error.transient).toBe(true);
  });

  it('ξεχωρίζει τα παροδικά από τα μόνιμα σφάλματα', () => {
    const base = {
      service: 'MAIL',
      method: 'GET',
      endpoint: '/api/x',
      attempts: 1,
    } as const;

    expect(new ZohoApiError({ ...base, status: 429 }).transient).toBe(true);
    expect(new ZohoApiError({ ...base, status: 502 }).transient).toBe(true);
    expect(new ZohoApiError({ ...base, status: 400 }).transient).toBe(false);
    expect(new ZohoApiError({ ...base, status: 404 }).transient).toBe(false);
  });
});

describe('ZohoHttpClient — αποτυχία απόκτησης token', () => {
  it('προωθεί αυτούσιο το σφάλμα του auth service χωρίς να κάνει κλήση', async () => {
    const seq = sequence([[200, { ok: true }]]);
    const auth = authStub();
    const failure = new ZohoAuthError('MAIL', 'HTTP 400 (invalid_client)');
    auth.getAccessToken.mockRejectedValue(failure);

    const client = new ZohoHttpClient(auth, {
      service: 'MAIL',
      baseUrl: MAIL_HOST,
      timeoutMs: 500,
      sleep: () => Promise.resolve(),
    });

    await expect(client.json({ method: 'GET', path: PATH })).rejects.toBe(
      failure,
    );
    expect(seq.count()).toBe(0);
  });
});

describe('ZohoHttpClientFactory', () => {
  it('φτιάχνει client με το timeout του config και τα headers του service', async () => {
    nock(DESK_HOST, {
      reqheaders: {
        authorization: 'Zoho-oauthtoken TOKEN-1',
        orgId: 'ORG-42',
      },
    })
      .get('/api/v1/tickets')
      .reply(200, { ok: true });

    const auth = authStub();
    const config = {
      zohoHttpTimeoutMs: 500,
    } as unknown as AppConfigService;

    const factory = new ZohoHttpClientFactory(
      auth as unknown as ZohoAuthService,
      config,
    );
    const client = factory.create({
      service: 'DESK',
      baseUrl: DESK_HOST,
      extraHeaders: { orgId: 'ORG-42' },
    });

    await expect(
      client.json({ method: 'GET', path: '/api/v1/tickets' }),
    ).resolves.toEqual({ ok: true });
    expect(client.service).toBe('DESK');
  });
});
