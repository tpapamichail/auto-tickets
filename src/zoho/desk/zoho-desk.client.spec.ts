import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import nock from 'nock';

import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ZohoApiError } from '../../common/errors/domain-errors';
import {
  ZohoHttpClient,
  ZohoHttpClientFactory,
  ZohoTokenProvider,
} from '../zoho-http.client';
import { ZohoDeskClient } from './zoho-desk.client';

const DESK_HOST = 'https://desk.zoho.test';
const ORG_ID = 'ORG-42';

/**
 * Fixtures φορτωμένα με `readFileSync` (όχι `import`) — το `tsconfig.json`
 * δεν έχει `resolveJsonModule`, ίδια σύμβαση με το
 * `test/fixtures/emails/index.ts`.
 */
function fixture(name: string): Record<string, unknown> {
  const raw = readFileSync(
    join(__dirname, '../../../test/fixtures/zoho-desk', name),
    'utf8',
  );
  return JSON.parse(raw) as Record<string, unknown>;
}

interface AuthStub extends ZohoTokenProvider {
  getAccessToken: jest.Mock<Promise<string>, [service: string]>;
  invalidate: jest.Mock<Promise<void>, [service: string]>;
}

/** Ίδια λογική generation του κοινού http spec: invalidate → νέο token. */
function authStub(): AuthStub {
  let generation = 1;
  return {
    getAccessToken: jest.fn(() => Promise.resolve(`TOKEN-${generation}`)),
    invalidate: jest.fn(() => {
      generation += 1;
      return Promise.resolve();
    }),
  } as unknown as AuthStub;
}

interface Harness {
  client: ZohoDeskClient;
  auth: AuthStub;
  delays: number[];
}

/**
 * Στήνει τον `ZohoDeskClient` όπως θα τον έφτιαχνε το πραγματικό
 * `ZohoHttpClientFactory` — ίδια συνταγή με αυτή που δόθηκε στο task:
 * ένα stub factory που φτιάχνει έναν πραγματικό `ZohoHttpClient` πάνω σε
 * stub auth, χωρίς καμία πραγματική αναμονή.
 */
function createHarness(): Harness {
  const delays: number[] = [];
  const auth = authStub();

  const factory = {
    create: (options: Record<string, unknown>) =>
      new ZohoHttpClient(auth, {
        timeoutMs: 500,
        random: () => 0,
        sleep: (ms: number) => {
          delays.push(ms);
          return Promise.resolve();
        },
        ...options,
      } as ConstructorParameters<typeof ZohoHttpClient>[1]),
  } as unknown as ZohoHttpClientFactory;

  // D17: το base url μένει bootstrap (region)· το orgId είναι λειτουργική
  // ρύθμιση και διαβάζεται ανά κλήση.
  const config = {
    zohoDeskBaseUrl: DESK_HOST,
  } as unknown as AppConfigService;

  const settings = {
    snapshot: () =>
      Promise.resolve({ zohoDeskOrgId: ORG_ID } as unknown as SettingsSnapshot),
  } as unknown as SettingsService;

  const client = new ZohoDeskClient(factory, config, settings);

  return { client, auth, delays };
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

describe('ZohoDeskClient — findContactByEmail', () => {
  it('επιστρέφει την επαφή όταν το search βρίσκει αποτέλεσμα', async () => {
    nock(DESK_HOST, { reqheaders: { orgId: ORG_ID } })
      .get('/api/v1/contacts/search')
      .query({ email: 'maria.papadopoulou@example.com' })
      .reply(200, fixture('contact-search-found.json'));

    const { client } = createHarness();

    await expect(
      client.findContactByEmail('maria.papadopoulou@example.com'),
    ).resolves.toEqual({
      id: '1320663000004551001',
      firstName: 'Μαρία',
      lastName: 'Παπαδοπούλου',
      email: 'maria.papadopoulou@example.com',
      phone: '+306912345678',
    });
  });

  it('επιστρέφει null (όχι exception) όταν το search γυρίζει {data: []}', async () => {
    nock(DESK_HOST)
      .get('/api/v1/contacts/search')
      .query(true)
      .reply(200, fixture('contact-search-empty.json'));

    const { client } = createHarness();

    await expect(
      client.findContactByEmail('unknown@example.com'),
    ).resolves.toBeNull();
  });

  it('επιστρέφει null (όχι exception) όταν το search γυρίζει 204 No Content', async () => {
    nock(DESK_HOST).get('/api/v1/contacts/search').query(true).reply(204);

    const { client } = createHarness();

    await expect(
      client.findContactByEmail('unknown@example.com'),
    ).resolves.toBeNull();
  });

  it('στέλνει το header orgId στο αίτημα αναζήτησης', async () => {
    let sawOrgHeader = false;
    nock(DESK_HOST)
      .get('/api/v1/contacts/search')
      .query(true)
      .reply(function reply() {
        sawOrgHeader = this.req.headers['orgid'] === ORG_ID;
        return [200, fixture('contact-search-empty.json')];
      });

    const { client } = createHarness();
    await client.findContactByEmail('unknown@example.com');

    expect(sawOrgHeader).toBe(true);
  });
});

describe('ZohoDeskClient — createContact', () => {
  it('στέλνει POST /api/v1/contacts με το header orgId και επιστρέφει την επαφή', async () => {
    let sawOrgHeader = false;
    nock(DESK_HOST)
      .post('/api/v1/contacts', {
        firstName: 'Γιώργος',
        lastName: 'Ιωάννου',
        email: 'giorgos.ioannou@example.com',
        phone: '+306987654321',
      })
      .reply(function reply() {
        sawOrgHeader = this.req.headers['orgid'] === ORG_ID;
        return [201, fixture('contact-created.json')];
      });

    const { client } = createHarness();

    const contact = await client.createContact({
      firstName: 'Γιώργος',
      lastName: 'Ιωάννου',
      email: 'giorgos.ioannou@example.com',
      phone: '+306987654321',
    });

    expect(sawOrgHeader).toBe(true);
    expect(contact).toEqual({
      id: '1320663000004551002',
      firstName: 'Γιώργος',
      lastName: 'Ιωάννου',
      email: 'giorgos.ioannou@example.com',
      phone: '+306987654321',
    });
  });
});

describe('ZohoDeskClient — createTicket', () => {
  const input = {
    departmentId: '1320663000000006907',
    contactId: '1320663000004551001',
    subject: 'Πρόβλημα σύνδεσης email',
    description: 'Ο πελάτης δεν μπορεί να συνδεθεί στο webmail.',
    priority: 'High' as const,
  };

  it('δημιουργεί ticket και επιστρέφει το αποτέλεσμα', async () => {
    nock(DESK_HOST)
      .post('/api/v1/tickets')
      .reply(201, fixture('ticket-created.json'));

    const { client } = createHarness();

    await expect(client.createTicket(input)).resolves.toEqual({
      id: '1320663000009876543',
      ticketNumber: '1042',
      subject: 'Πρόβλημα σύνδεσης email',
      status: 'Ανοιχτό',
      priority: 'High',
      departmentId: '1320663000000006907',
      contactId: '1320663000004551001',
      tags: ['email', 'urgent'],
    });
  });

  it('το payload ΔΕΝ περιέχει τα κλειδιά category/tags — το Desk απαντά 422 UNPROCESSABLE_ENTITY στο tags (επιβεβαιωμένο ζωντανά)', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    nock(DESK_HOST)
      .post('/api/v1/tickets', (body: Record<string, unknown>) => {
        capturedBody = body;
        return true;
      })
      .reply(201, fixture('ticket-created.json'));

    const { client } = createHarness();
    await client.createTicket(input);

    expect(capturedBody).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(capturedBody, 'category')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(capturedBody, 'tags')).toBe(
      false,
    );
    expect(capturedBody).toEqual({
      departmentId: input.departmentId,
      contactId: input.contactId,
      subject: input.subject,
      description: input.description,
      priority: input.priority,
    });
  });

  it('στέλνει το priority του classifier αυτούσιο, χωρίς μετάφραση', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    nock(DESK_HOST)
      .post('/api/v1/tickets', (body: Record<string, unknown>) => {
        capturedBody = body;
        return true;
      })
      .reply(201, fixture('ticket-created.json'));

    const { client } = createHarness();
    await client.createTicket({ ...input, priority: 'Medium' });

    expect(capturedBody?.priority).toBe('Medium');
  });
});

describe('ZohoDeskClient — associateTags', () => {
  const TICKET_ID = '1320663000009876543';

  it('στέλνει POST /api/v1/tickets/{id}/associateTag με σχήμα {tags: [...]} — επιβεβαιωμένο ζωντανά', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    let sawOrgHeader = false;
    nock(DESK_HOST)
      .post(
        `/api/v1/tickets/${TICKET_ID}/associateTag`,
        (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        },
      )
      .reply(function reply() {
        sawOrgHeader = this.req.headers['orgid'] === ORG_ID;
        return [
          200,
          {
            data: [
              { name: 'billing', tagType: 'MANUAL', id: '1320663000080330001' },
              {
                name: 'contains-credentials',
                tagType: 'MANUAL',
                id: '1320663000080330002',
              },
            ],
          },
        ];
      });

    const { client } = createHarness();

    await expect(
      client.associateTags(TICKET_ID, ['billing', 'contains-credentials']),
    ).resolves.toBeUndefined();

    expect(sawOrgHeader).toBe(true);
    expect(capturedBody).toEqual({ tags: ['billing', 'contains-credentials'] });
  });

  it('πετά ZohoApiError όταν το associateTag αποτυγχάνει', async () => {
    nock(DESK_HOST)
      .post(`/api/v1/tickets/${TICKET_ID}/associateTag`)
      .reply(400, { message: 'invalid tag' });

    const { client } = createHarness();

    await expect(
      client.associateTags(TICKET_ID, ['billing']),
    ).rejects.toBeInstanceOf(ZohoApiError);
  });
});

describe('ZohoDeskClient — addComment', () => {
  it('στέλνει POST /api/v1/tickets/{id}/comments και δεν επιστρέφει τίποτα', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    nock(DESK_HOST)
      .post(
        '/api/v1/tickets/1320663000009876543/comments',
        (body: Record<string, unknown>) => {
          capturedBody = body;
          return true;
        },
      )
      .reply(204);

    const { client } = createHarness();

    await expect(
      client.addComment('1320663000009876543', 'Το θέμα έχει επιλυθεί.'),
    ).resolves.toBeUndefined();
    expect(capturedBody?.content).toBe('Το θέμα έχει επιλυθεί.');
  });
});

/**
 * Discovery για τη φόρμα ρυθμίσεων (T31): τα IDs επιλέγονται από λίστα αντί
 * να ανακαλύπτονται με script. Τα ονόματα των πεδίων είναι αυτά που είδε
 * ζωντανά το `scripts/zoho-discover.mjs` — `companyName`, όχι `name`.
 */
describe('ZohoDeskClient — listOrganizations', () => {
  it('χαρτογραφεί id/companyName σε { id, name }', async () => {
    nock(DESK_HOST)
      .get('/api/v1/organizations')
      .reply(200, {
        data: [
          { id: 660405058, companyName: 'Pointer', portalName: 'pointergr' },
          {
            id: '919565358',
            portalName: 'pointergr1774953979901',
          },
        ],
      });

    const { client } = createHarness();

    await expect(client.listOrganizations()).resolves.toEqual([
      { id: '660405058', name: 'Pointer' },
      { id: '919565358', name: 'pointergr1774953979901' },
    ]);
  });

  it('πετά ZohoApiError σε αποτυχία — ποτέ κενή λίστα', async () => {
    nock(DESK_HOST).get('/api/v1/organizations').times(5).reply(500);

    const { client } = createHarness();

    await expect(client.listOrganizations()).rejects.toBeInstanceOf(
      ZohoApiError,
    );
  });
});

describe('ZohoDeskClient — listDepartments', () => {
  /**
   * Το δεύτερο τμήμα έχει **αριθμητικό** id και χωρίς `isDefault` — και τα δύο
   * τα κανονικοποιεί ο client.
   *
   * Το id είναι σκόπιμα μικρό: τα πραγματικά ids του Desk (`1320663…044`)
   * ξεπερνούν το `Number.MAX_SAFE_INTEGER`, οπότε ως JSON **αριθμοί** θα είχαν
   * ήδη χαλάσει μέσα στο `JSON.parse` — γι' αυτό το Zoho τα στέλνει ως strings.
   * Ένα fixture με τέτοιο αριθμό θα έλεγχε μια περίπτωση που δεν υπάρχει.
   */
  const DEPARTMENTS = {
    data: [
      { id: '1320663000000006907', name: 'Support', isDefault: true },
      { id: 1320663, name: 'Sales' },
    ],
  };

  it('ζητά μόνο τα ενεργά departments του αποθηκευμένου org', async () => {
    nock(DESK_HOST, { reqheaders: { orgId: ORG_ID } })
      .get('/api/v1/departments')
      .query({ isEnabled: 'true' })
      .reply(200, DEPARTMENTS);

    const { client } = createHarness();

    await expect(client.listDepartments()).resolves.toEqual([
      { id: '1320663000000006907', name: 'Support', isDefault: true },
      { id: '1320663', name: 'Sales', isDefault: false },
    ]);
  });

  /**
   * Ο χρήστης αλλάζει org στη φόρμα και βλέπει αμέσως τα departments του —
   * πριν σωθεί οτιδήποτε. Το ίδιο μονοπάτι επικυρώνει το «ανήκει το τμήμα στο
   * org;» πάνω στις **υποψήφιες** τιμές.
   */
  it('στέλνει το orgId της παραμέτρου, όχι της αποθηκευμένης ρύθμισης', async () => {
    nock(DESK_HOST, { reqheaders: { orgId: '919565358' } })
      .get('/api/v1/departments')
      .query({ isEnabled: 'true' })
      .reply(200, DEPARTMENTS);

    const { client } = createHarness();

    await expect(client.listDepartments('919565358')).resolves.toHaveLength(2);
  });
});

describe('ZohoDeskClient — orgId σε κάθε προσπάθεια (και retries)', () => {
  it('ξαναστέλνει το header orgId σε επανάληψη μετά από 429', async () => {
    const seenOrgHeaders: Array<string | undefined> = [];
    let call = 0;
    nock(DESK_HOST)
      .get('/api/v1/contacts/search')
      .query(true)
      .times(2)
      .reply(function reply() {
        seenOrgHeaders.push(this.req.headers['orgid']);
        call += 1;
        if (call === 1) {
          return [429, { message: 'rate limited' }, { 'Retry-After': '0' }];
        }
        return [200, fixture('contact-search-empty.json')];
      });

    const { client, delays } = createHarness();

    await expect(
      client.findContactByEmail('unknown@example.com'),
    ).resolves.toBeNull();

    expect(seenOrgHeaders).toEqual([ORG_ID, ORG_ID]);
    expect(delays.length).toBeGreaterThan(0);
  });

  it('σε 401 ακυρώνει το token DESK (όχι MAIL) και ξαναστέλνει με νέο token', async () => {
    let firstAuth = '';
    let secondAuth = '';
    let call = 0;
    nock(DESK_HOST)
      .get('/api/v1/contacts/search')
      .query(true)
      .times(2)
      .reply(function reply() {
        call += 1;
        const auth = this.req.headers['authorization'];
        if (call === 1) {
          firstAuth = auth;
          return [401, { message: 'unauthorized' }];
        }
        secondAuth = auth;
        return [200, fixture('contact-search-empty.json')];
      });

    const { client, auth } = createHarness();

    await expect(
      client.findContactByEmail('unknown@example.com'),
    ).resolves.toBeNull();

    expect(auth.invalidate).toHaveBeenCalledWith('DESK');
    expect(auth.invalidate).not.toHaveBeenCalledWith('MAIL');
    expect(firstAuth).toBe('Zoho-oauthtoken TOKEN-1');
    expect(secondAuth).toBe('Zoho-oauthtoken TOKEN-2');
  });

  it('πετά ZohoApiError μετά την εξάντληση των επαναλήψεων σε συνεχόμενα 500', async () => {
    nock(DESK_HOST)
      .get('/api/v1/contacts/search')
      .query(true)
      .times(10)
      .reply(500, { message: 'server error' });

    const { client } = createHarness();

    await expect(
      client.findContactByEmail('unknown@example.com'),
    ).rejects.toBeInstanceOf(ZohoApiError);
  });
});
