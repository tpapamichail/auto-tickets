import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import nock from 'nock';

import { ZohoApiError } from '../../common/errors/domain-errors';
import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ZohoHttpClient, ZohoHttpClientFactory } from '../zoho-http.client';
import {
  ZohoMailAccountWire,
  ZohoMailApiEnvelope,
  ZohoMailContentWire,
  ZohoMailFolderWire,
  ZohoMailMessageWire,
} from './dto/zoho-mail-wire.dto';
import {
  MailFolderSettingKey,
  MailFolderSettings,
  ZohoMailClient,
} from './zoho-mail.client';

const MAIL_HOST = 'https://mail.zoho.test';
const ACCOUNT_ID = 'A1';

const FIXTURES_DIR = join(__dirname, '../../../test/fixtures/zoho-mail');

/**
 * Τα fixtures ζουν σε JSON και φορτώνονται με `readFileSync` (όχι
 * `import`) γιατί το `tsconfig.json` δεν έχει `resolveJsonModule` — ίδια
 * σύμβαση με το `test/fixtures/emails`.
 */
function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, name), 'utf8')) as T;
}

interface AuthStub {
  getAccessToken: jest.Mock<Promise<string>, [service: string]>;
  invalidate: jest.Mock<Promise<void>, [service: string]>;
}

function authStub(): AuthStub {
  const stub: AuthStub = {
    getAccessToken: jest.fn(() => Promise.resolve('TOKEN-1')),
    invalidate: jest.fn(() => Promise.resolve()),
  } as unknown as AuthStub;

  return stub;
}

/**
 * Ίδια συνταγή με αυτή που δίνει το task file: μηδέν πραγματική αναμονή
 * (`sleep`/`random` stubs) ώστε τα 5 retries να μη στοιχίζουν
 * δευτερόλεπτα πραγματικού χρόνου.
 */
/** Ο `SettingsService` ως stub: μόνο το `snapshot()` χρησιμοποιείται. */
function settingsStub(values: Record<string, unknown>): SettingsService {
  return {
    snapshot: () => Promise.resolve(values as unknown as SettingsSnapshot),
  } as unknown as SettingsService;
}

function createClient(auth: AuthStub = authStub()): {
  client: ZohoMailClient;
  auth: AuthStub;
  delays: number[];
} {
  const delays: number[] = [];
  const factory = {
    create: (options: Parameters<ZohoHttpClientFactory['create']>[0]) =>
      new ZohoHttpClient(auth, {
        ...options,
        timeoutMs: 500,
        random: () => 0,
        sleep: (ms: number) => {
          delays.push(ms);
          return Promise.resolve();
        },
      }),
  } as unknown as ZohoHttpClientFactory;

  // D17: το base url μένει bootstrap· το accountId είναι λειτουργική ρύθμιση.
  const config = {
    zohoMailBaseUrl: MAIL_HOST,
  } as unknown as AppConfigService;

  const settings = settingsStub({ zohoMailAccountId: ACCOUNT_ID });

  return {
    client: new ZohoMailClient(factory, config, settings),
    auth,
    delays,
  };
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

describe('ZohoMailClient — listMessages', () => {
  it('χαρτογραφεί τα μηνύματα του messages/view σε MailMessageSummary', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();

    const result = await client.listMessages({
      folderId: '4694303000000008014',
      start: 0,
      limit: 50,
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      messageId: '4694303000000123456',
      folderId: '4694303000000008014',
      subject: 'Πρόβλημα με την παραγγελία μου',
    });
  });

  /**
   * Το `messages/view` δεν στέλνει threadId — το fixture το είχε επειδή ήταν
   * γραμμένο από την τεκμηρίωση, και γι' αυτό το bug πέρασε απαρατήρητο μέχρι
   * το πρώτο ζωντανό τρέξιμο. Το νήμα βγαίνει από τα RFC 5322 headers.
   */
  it('δεν επινοεί threadId — το Zoho δεν στέλνει τέτοιο πεδίο', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(
        200,
        loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
          'messages-view.json',
        ),
      );

    const { client } = createClient();
    const result = await client.listMessages({
      folderId: '4694303000000008014',
      start: 0,
      limit: 50,
    });

    expect(result[0]).not.toHaveProperty('threadId');
  });

  it('σέβεται τα start/limit στα query params του αιτήματος', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
      'messages-view-empty.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query({ folderId: 'F1', start: '10', limit: '25' })
      .reply(200, fixture);

    const { client } = createClient();

    await expect(
      client.listMessages({ folderId: 'F1', start: 10, limit: 25 }),
    ).resolves.toEqual([]);
  });

  it('μετατρέπει το receivedTime (epoch millis ως string) σε Date', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();
    const [first] = await client.listMessages({
      folderId: 'F1',
      start: 0,
      limit: 50,
    });

    expect(first.receivedTime).toBeInstanceOf(Date);
    expect(first.receivedTime.getTime()).toBe(1737984000000);
  });

  it('κανονικοποιεί fromAddress με ελληνικό display name σε εισαγωγικά και πεζά email', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();
    const [first] = await client.listMessages({
      folderId: 'F1',
      start: 0,
      limit: 50,
    });

    expect(first.fromAddress).toBe('giorgos.p@example.gr');
    expect(first.fromName).toBe('Γιώργος Παπαδόπουλος');
  });

  it('κανονικοποιεί fromAddress με display name χωρίς εισαγωγικά', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();
    const [, second] = await client.listMessages({
      folderId: 'F1',
      start: 0,
      limit: 50,
    });

    expect(second.fromAddress).toBe('maria@pelatis.example');
    expect(second.fromName).toBe('Maria Ioannou');
  });

  it('κρατά μόνο τη διεύθυνση όταν δεν υπάρχει display name', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();
    const [, , third] = await client.listMessages({
      folderId: 'F1',
      start: 0,
      limit: 50,
    });

    expect(third.fromAddress).toBe('no-reply@example.com');
    expect(third.fromName).toBeUndefined();
  });

  it('γυρίζει hasAttachment true/false και το παραλείπει όταν λείπει', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
        'messages-view.json',
      );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();
    const [first, second, third] = await client.listMessages({
      folderId: 'F1',
      start: 0,
      limit: 50,
    });

    expect(first.hasAttachment).toBe(true);
    expect(second.hasAttachment).toBe(false);
    expect(third.hasAttachment).toBeUndefined();
  });

  it('επιστρέφει άδειο πίνακα όταν ο φάκελος δεν έχει μηνύματα', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
      'messages-view-empty.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client } = createClient();

    await expect(
      client.listMessages({ folderId: 'F1', start: 0, limit: 50 }),
    ).resolves.toEqual([]);
  });
});

describe('ZohoMailClient — getContent', () => {
  /**
   * Το content endpoint θέλει **και** folderId στο path. Χωρίς αυτό το Zoho
   * απαντά 404 (επιβεβαιωμένο ζωντανά, 2026-07-28).
   */
  it('βγάζει το κείμενο από το data.content, όχι από το ίδιο το data', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailContentWire>>(
      'message-content.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders/F1/messages/M1/content`)
      .reply(200, fixture);

    const { client } = createClient();

    const content = await client.getContent('M1', 'F1');

    expect(content).toBe(fixture.data.content);
    expect(typeof content).toBe('string');
  });

  it('δεν χτυπά το path χωρίς folderId — εκεί το Zoho απαντά 404', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/M1/content`)
      .reply(404, { data: { errorCode: 'URL_NOT_FOUND' } });
    const scope = nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders/F1/messages/M1/content`)
      .reply(200, { data: { messageId: 'M1', content: 'ok' } });

    const { client } = createClient();

    await expect(client.getContent('M1', 'F1')).resolves.toBe('ok');
    expect(scope.isDone()).toBe(true);
  });

  /**
   * Ο normalizer καλεί `text.replace` — ένα αντικείμενο εδώ σκάει με
   * `text.replace is not a function` στο επόμενο stage, μακριά από την αιτία.
   */
  it('επιστρέφει κενό string όταν λείπει το content, ποτέ αντικείμενο', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders/F1/messages/M1/content`)
      .reply(200, { data: { messageId: 'M1' } });

    const { client } = createClient();

    await expect(client.getContent('M1', 'F1')).resolves.toBe('');
  });
});

describe('ZohoMailClient — getOriginalMessage', () => {
  it('επιστρέφει το raw RFC822 σώμα αυτούσιο, χωρίς parsing', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailContentWire>>(
      'original-message.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/M1/originalmessage`)
      .reply(200, fixture, { 'content-type': 'application/json' });

    const { client } = createClient();

    await expect(client.getOriginalMessage('M1')).resolves.toBe(
      fixture.data.content,
    );
  });

  /**
   * Το endpoint απαντά **JSON**, όχι `message/rfc822` (επιβεβαιωμένο ζωντανά,
   * 2026-07-28). Αν επιστραφεί το ωμό σώμα, ο header parser «διαβάζει» το JSON
   * σαν headers: βγάζει `{"status"` ως όνομα header, δεν βρίσκει ποτέ
   * `Auto-Submitted` ούτε `Message-ID`, και ο κανόνας #1 σιωπηλά δεν πιάνει
   * τίποτα. Καμία εξαίρεση — απλώς λάθος αποφάσεις.
   */
  it('δεν επιστρέφει ποτέ το JSON envelope ως RFC822', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailContentWire>>(
      'original-message.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/M1/originalmessage`)
      .reply(200, fixture, { 'content-type': 'application/json' });

    const { client } = createClient();
    const raw = await client.getOriginalMessage('M1');

    expect(raw).not.toContain('"status"');
    expect(raw).toMatch(/^From: /);
  });

  it('επιστρέφει κενό string όταν λείπει το content', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/M1/originalmessage`)
      .reply(200, { data: { messageId: 'M1' } });

    const { client } = createClient();

    await expect(client.getOriginalMessage('M1')).resolves.toBe('');
  });
});

describe('ZohoMailClient — moveToFolder', () => {
  it('στέλνει PUT /updatemessage σε mode moveMessage με messageId array και destfolderId', async () => {
    nock(MAIL_HOST)
      .put(`/api/accounts/${ACCOUNT_ID}/updatemessage`, {
        mode: 'moveMessage',
        messageId: ['M1'],
        destfolderId: 'F2',
      })
      .reply(200, '');

    const { client } = createClient();

    await expect(client.moveToFolder('M1', 'F2')).resolves.toBeUndefined();
  });
});

describe('ZohoMailClient — markAsRead', () => {
  it('στέλνει PUT /updatemessage σε mode markAsRead με messageId array', async () => {
    nock(MAIL_HOST)
      .put(`/api/accounts/${ACCOUNT_ID}/updatemessage`, {
        mode: 'markAsRead',
        messageId: ['M1'],
      })
      .reply(200, '');

    const { client } = createClient();

    await expect(client.markAsRead('M1')).resolves.toBeUndefined();
  });
});

describe('ZohoMailClient — listFolders', () => {
  it('χαρτογραφεί folderName/folderType σε name/type', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailFolderWire[]>>('folders.json');
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, fixture);

    const { client } = createClient();

    const folders = await client.listFolders();

    expect(folders).toContainEqual({
      folderId: '4694303000000008014',
      name: 'Inbox',
      path: '/Inbox',
      type: 'Inbox',
    });
    expect(folders).toHaveLength(6);
  });
});

/**
 * `GET /api/accounts` — η λίστα λογαριασμών του token (T31).
 *
 * Υπάρχει επειδή το `zohoMailAccountId` είναι **υποχρεωτική** ρύθμιση: χωρίς
 * αυτό το endpoint θα ήταν το μοναδικό ID που ο χρήστης πρέπει ακόμη να βρει
 * τρέχοντας script.
 */
describe('ZohoMailClient — listAccounts', () => {
  it('χαρτογραφεί accountId/primaryEmailAddress/accountDisplayName', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailAccountWire[]>>('accounts.json');
    nock(MAIL_HOST).get('/api/accounts').reply(200, fixture);

    const { client } = createClient();

    const accounts = await client.listAccounts();

    expect(accounts[0]).toEqual({
      accountId: '4694303000000008002',
      primaryEmail: 'thomas@pointer.gr',
      displayName: 'thomaspb',
    });
  });

  /** Το `primaryEmailAddress` λείπει σε λογαριασμούς τύπου alias/group. */
  it('πέφτει στο mailboxAddress όταν λείπει το primaryEmailAddress', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailAccountWire[]>>('accounts.json');
    nock(MAIL_HOST).get('/api/accounts').reply(200, fixture);

    const { client } = createClient();

    const accounts = await client.listAccounts();

    expect(accounts[1]).toEqual({
      accountId: '4694303000000008003',
      primaryEmail: 'support@pointer.gr',
      displayName: '',
    });
  });

  it('πετά ZohoApiError όταν το Zoho δεν απαντά — ποτέ κενή λίστα', async () => {
    nock(MAIL_HOST).get('/api/accounts').times(5).reply(503);

    const { client } = createClient();

    await expect(client.listAccounts()).rejects.toBeInstanceOf(ZohoApiError);
  });
});

/**
 * `GET /accounts/{id}/labels` — σχήμα **επιβεβαιωμένο** ζωντανά (2026-07-30,
 * λογαριασμός thomas@pointer.gr, 14 ετικέτες, scope `ZohoMail.tags.READ`, D24).
 * Το όνομα είναι `displayName` — **όχι** `labelName`, που δεν υπάρχει καν στην
 * απάντηση. Τα fixtures εδώ είναι inline, όχι αρχείο JSON στο
 * `test/fixtures/zoho-mail/`.
 */
describe('ZohoMailClient — listLabels (D24, σχήμα επιβεβαιωμένο ζωντανά 2026-07-30)', () => {
  it('χαρτογραφεί τη λίστα ετικετών σε MailLabel[]', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/labels`)
      .reply(200, {
        status: { code: 200, description: 'success' },
        data: [
          {
            sequence: 1,
            labelId: 'L1',
            color: '#ff0000',
            tagId: 'L1',
            displayName: 'Χρειάζεται προσοχή',
            URI: `https://mail.zoho.com/api/accounts/${ACCOUNT_ID}/labels/L1`,
          },
          {
            sequence: 2,
            labelId: 'L2',
            tagId: 'L2',
            displayName: 'Έγινε ticket',
            URI: `https://mail.zoho.com/api/accounts/${ACCOUNT_ID}/labels/L2`,
          },
        ],
      });

    const { client } = createClient();

    const labels = await client.listLabels();

    expect(labels).toEqual([
      { labelId: 'L1', name: 'Χρειάζεται προσοχή', color: '#ff0000' },
      { labelId: 'L2', name: 'Έγινε ticket' },
    ]);
  });

  it('ετικέτα χωρίς displayName παίρνει το labelId ως όνομα', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/labels`)
      .reply(200, {
        status: { code: 200, description: 'success' },
        data: [{ labelId: 'L3' }],
      });

    const { client } = createClient();

    const labels = await client.listLabels();

    expect(labels).toEqual([{ labelId: 'L3', name: 'L3' }]);
  });

  it('επιστρέφει άδειο πίνακα όταν το data είναι κενό, χωρίς exception', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/labels`)
      .reply(200, { status: { code: 200, description: 'success' }, data: [] });

    const { client } = createClient();

    await expect(client.listLabels()).resolves.toEqual([]);
  });

  /** Ίδιο μοτίβο με το `listFolders(accountId)` (T31). */
  it('με ρητό accountId χτυπά εκείνον τον λογαριασμό, όχι της αποθηκευμένης ρύθμισης', async () => {
    nock(MAIL_HOST)
      .get('/api/accounts/OTHER-ACC/labels')
      .reply(200, { status: { code: 200, description: 'success' }, data: [] });

    const { client } = createClient();

    await expect(client.listLabels('OTHER-ACC')).resolves.toEqual([]);
  });
});

describe('ZohoMailClient — applyLabel (D24)', () => {
  it('στέλνει PUT /updatemessage σε mode applyLabel με labelId ΣΕ ARRAY — όχι σκέτο string', async () => {
    nock(MAIL_HOST)
      .put(`/api/accounts/${ACCOUNT_ID}/updatemessage`, {
        mode: 'applyLabel',
        messageId: ['M1'],
        labelId: ['L1'],
      })
      .reply(200, '');

    const { client } = createClient();

    await expect(client.applyLabel('M1', 'L1')).resolves.toBeUndefined();
  });

  /** Ο client δεν καταπίνει τίποτα — ο χειρισμός ανήκει στο act stage (T51). */
  it('προωθεί το σφάλμα του Zoho — δεν το καταπίνει', async () => {
    nock(MAIL_HOST)
      .put(`/api/accounts/${ACCOUNT_ID}/updatemessage`)
      .times(5)
      .reply(503, {});

    const { client } = createClient();

    await expect(client.applyLabel('M1', 'L1')).rejects.toBeInstanceOf(
      ZohoApiError,
    );
  });
});

/**
 * Το `listFolders()` δέχεται **προαιρετικό** accountId (T31): το UI ζητά τους
 * φακέλους ενός λογαριασμού που ο χρήστης μόλις διάλεξε και δεν έχει σωθεί
 * ακόμη πουθενά — και το ίδιο μονοπάτι επικυρώνει τους υποψήφιους φακέλους
 * πριν την αποθήκευση.
 */
describe('ZohoMailClient — listFolders με ρητό accountId', () => {
  it('χρησιμοποιεί τον λογαριασμό της παραμέτρου αντί της αποθηκευμένης ρύθμισης', async () => {
    const fixture =
      loadFixture<ZohoMailApiEnvelope<ZohoMailFolderWire[]>>('folders.json');
    nock(MAIL_HOST).get('/api/accounts/OTHER-ACC/folders').reply(200, fixture);

    const { client } = createClient();

    const folders = await client.listFolders('OTHER-ACC');

    expect(folders).toHaveLength(6);
  });
});

describe('ZohoMailClient — κληρονομεί τη συμπεριφορά retry/backoff/401 του ZohoHttpClient', () => {
  it('429 → backoff → επιτυχία στην τρίτη προσπάθεια', async () => {
    let calls = 0;
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
      'messages-view-empty.json',
    );
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .times(3)
      .reply(() => {
        calls += 1;
        return calls < 3 ? [429, {}] : [200, fixture];
      });

    const { client, delays } = createClient();

    await expect(
      client.listMessages({ folderId: 'F1', start: 0, limit: 50 }),
    ).resolves.toEqual([]);
    expect(calls).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it('401 → invalidate → ένα retry → επιτυχία', async () => {
    const fixture = loadFixture<ZohoMailApiEnvelope<ZohoMailMessageWire[]>>(
      'messages-view-empty.json',
    );
    nock(MAIL_HOST, {
      reqheaders: { authorization: 'Zoho-oauthtoken TOKEN-1' },
    })
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(401, {});
    nock(MAIL_HOST, {
      reqheaders: { authorization: 'Zoho-oauthtoken TOKEN-1' },
    })
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .reply(200, fixture);

    const { client, auth } = createClient();

    await expect(
      client.listMessages({ folderId: 'F1', start: 0, limit: 50 }),
    ).resolves.toEqual([]);
    expect(auth.invalidate).toHaveBeenCalledTimes(1);
    expect(auth.invalidate).toHaveBeenCalledWith('MAIL');
  });

  it('μετά από 5 × 429 πετά ZohoApiError', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/messages/view`)
      .query(true)
      .times(5)
      .reply(429, {});

    const { client } = createClient();

    const error = await client
      .listMessages({ folderId: 'F1', start: 0, limit: 50 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZohoApiError);
    expect(error).toMatchObject({ status: 429, attempts: 5 });
  });
});

/**
 * Ο έλεγχος των folder IDs (D15). Το app δεν δημιουργεί ποτέ φακέλους — μόνο
 * επιβεβαιώνει ότι τα IDs του config υπάρχουν. Χωρίς αυτόν τον έλεγχο ένα
 * λάθος ID φαίνεται μόνο σε runtime, ως αποτυχία μετακίνησης ανά μήνυμα.
 *
 * **Δεν κρασάρει πια το boot** (T29/D18): απαντά, και ο `ReadinessService`
 * μεταφράζει την απάντηση σε `FOLDER_NOT_FOUND` και σε 503 του `/health/ready`.
 */
describe('ZohoMailClient — έλεγχος φακέλων (D15)', () => {
  // Ίδιος τύπος με αυτόν που περιμένει το `listFolders()` του client
  // (`ZohoMailApiEnvelope<ZohoMailFolderWire[]>`) — το `unknown` δεν αρκεί
  // εδώ γιατί το `nock().reply()` χρειάζεται συγκεκριμένο `Body` για να
  // διαλέξει overload.
  const FOLDERS =
    loadFixture<ZohoMailApiEnvelope<ZohoMailFolderWire[]>>('folders.json');

  function bootSettings(
    overrides: Partial<Record<MailFolderSettingKey, string>> = {},
  ): MailFolderSettings {
    return {
      zohoMailInboxFolderId: '4694303000000008014',
      zohoMailReviewFolderId: '4694303000010059001',
      zohoMailTicketedFolderId: '4694303000010059002',
      zohoMailSkippedFolderId: '4694303000010059003',
      ...overrides,
    };
  }

  function bootClient(
    settings: Record<string, unknown> = { zohoMailAccountId: ACCOUNT_ID },
  ): ZohoMailClient {
    const factory = {
      create: (options: Parameters<ZohoHttpClientFactory['create']>[0]) =>
        new ZohoHttpClient(authStub(), {
          ...options,
          timeoutMs: 500,
          random: () => 0,
          sleep: () => Promise.resolve(),
        }),
    } as unknown as ZohoHttpClientFactory;

    return new ZohoMailClient(
      factory,
      { zohoMailBaseUrl: MAIL_HOST } as unknown as AppConfigService,
      settingsStub(settings),
    );
  }

  it('δεν έχει πια boot check — τίποτα δεν τρέχει στο onModuleInit', () => {
    expect(
      (bootClient() as unknown as { onModuleInit?: unknown }).onModuleInit,
    ).toBeUndefined();
  });

  it('περνά όταν και τα τέσσερα folder IDs υπάρχουν στον λογαριασμό', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    await expect(bootClient().verifyFolders(bootSettings())).resolves.toEqual({
      ok: true,
    });
  });

  it('ονομάζει το άγνωστο folder id αντί να σκάσει, όταν λείπει φάκελος', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    const result = await bootClient().verifyFolders(
      bootSettings({ zohoMailReviewFolderId: '9999999999999999999' }),
    );

    expect(result).toMatchObject({
      ok: false,
      reason: 'missing',
      missing: ['zohoMailReviewFolderId'],
    });
    expect(result.ok === false && result.detail).toMatch(/9999999999999999999/);
  });

  it('ονομάζει τη μεταβλητή που φταίει, ώστε να ξέρεις τι να διορθώσεις', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    const result = await bootClient().verifyFolders(
      bootSettings({ zohoMailTicketedFolderId: 'λάθος-id' }),
    );

    expect(result.ok === false && result.detail).toMatch(
      /ZOHO_MAIL_TICKETED_FOLDER_ID/,
    );
  });

  it('πιάνει και τον φάκελο skipped, όχι μόνο τους τρεις παλιούς', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    const result = await bootClient().verifyFolders(
      bootSettings({ zohoMailSkippedFolderId: '9999999999999999998' }),
    );

    expect(result).toMatchObject({
      ok: false,
      missing: ['zohoMailSkippedFolderId'],
    });
    expect(result.ok === false && result.detail).toMatch(
      /ZOHO_MAIL_SKIPPED_FOLDER_ID/,
    );
  });

  /**
   * D24: ο έλεγχος αφορά **όσα κλειδιά του δοθούν**. Μια έκβαση ρυθμισμένη σε
   * `label` δεν έχει φάκελο να ελεγχθεί — και ένα folder id που δεν
   * χρησιμοποιείται δεν επιτρέπεται να κρατά το gate κλειστό επειδή κάποιος
   * έσβησε τον φάκελο.
   */
  it('ελέγχει μόνο τα folder ids που του δόθηκαν', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    await expect(
      bootClient().verifyFolders({
        zohoMailInboxFolderId: '4694303000000008014',
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('αγνοεί κενό folder id αντί να το θεωρεί ανύπαρκτο φάκελο', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .reply(200, FOLDERS);

    await expect(
      bootClient().verifyFolders({
        zohoMailInboxFolderId: '4694303000000008014',
        zohoMailReviewFolderId: '   ',
      }),
    ).resolves.toEqual({ ok: true });
  });

  /**
   * T31: το validation πριν την αποθήκευση τρέχει πάνω στο **υποψήφιο**
   * snapshot. Ένα PUT που αλλάζει ταυτόχρονα λογαριασμό και φακέλους πρέπει να
   * ελέγξει τους νέους φακέλους στον **νέο** λογαριασμό — αλλιώς περνά ρύθμιση
   * που θα σκάσει στην πρώτη μετακίνηση μηνύματος.
   */
  it('ελέγχει τους φακέλους του υποψήφιου λογαριασμού, όχι του αποθηκευμένου', async () => {
    nock(MAIL_HOST).get('/api/accounts/NEW-ACC/folders').reply(200, FOLDERS);

    const result = await bootClient().verifyFolders({
      ...bootSettings(),
      zohoMailAccountId: 'NEW-ACC',
    });

    expect(result).toEqual({ ok: true });
  });

  it('επιστρέφει unreachable —όχι exception— όταν το Zoho δεν απαντά', async () => {
    nock(MAIL_HOST)
      .get(`/api/accounts/${ACCOUNT_ID}/folders`)
      .times(5)
      .reply(503);

    await expect(
      bootClient().verifyFolders(bootSettings()),
    ).resolves.toMatchObject({ ok: false, reason: 'unreachable' });
  });
});
