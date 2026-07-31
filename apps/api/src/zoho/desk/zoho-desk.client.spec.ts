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

/**
 * Το ανέβασμα συνημμένου είναι η μόνη κλήση του Desk που δεν είναι JSON:
 * `multipart/form-data` με πεδίο `file`. Τα tests κοιτούν το **raw** σώμα,
 * γιατί ό,τι σπάει εδώ (λείπον boundary, κακό filename, άδειο σώμα στο
 * retry) δεν φαίνεται σε κανένα parsed αντικείμενο.
 */
describe('ZohoDeskClient — uploadAttachment', () => {
  const TICKET_ID = '1320663000009876543';
  const ATTACHMENTS_PATH = `/api/v1/tickets/${TICKET_ID}/attachments`;

  /** Επιβεβαιωμένο ζωντανά: 200 (όχι 201) με αυτά ακριβώς τα κλειδιά. */
  const UPLOADED = {
    id: '1320663000080440001',
    creatorId: '1320663000000185001',
    name: 'apodeixi.pdf',
    size: '48',
    isPublic: false,
    createdTime: '2026-07-29T09:15:22.000Z',
    previewurl: 'https://desk.zoho.eu/preview/1320663000080440001',
    href: 'https://desk.zoho.eu/api/v1/attachments/1320663000080440001',
  };

  function rawRequestBody(context: { req: unknown }): string {
    const { requestBodyBuffers } = context.req as {
      requestBodyBuffers?: Buffer[];
    };
    return Buffer.concat(requestBodyBuffers ?? []).toString('utf8');
  }

  function fileWith(
    filename: string,
    content = 'ΠΕΡΙΕΧΟΜΕΝΟ',
    contentType = 'application/pdf',
  ) {
    return {
      filename,
      contentType,
      bytes: new TextEncoder().encode(content),
    };
  }

  it('ανεβάζει το αρχείο ως multipart με πεδίο file και επιστρέφει το συνημμένο', async () => {
    let body = '';
    let contentType = '';
    let sawOrgHeader = false;
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        body = rawRequestBody(this);
        contentType = String(this.req.headers['content-type']);
        sawOrgHeader = this.req.headers['orgid'] === ORG_ID;
        return [200, UPLOADED];
      });

    const { client } = createHarness();

    await expect(
      client.uploadAttachment(TICKET_ID, fileWith('apodeixi.pdf')),
    ).resolves.toEqual(UPLOADED);

    expect(sawOrgHeader).toBe(true);
    expect(contentType).toMatch(/^multipart\/form-data; boundary=.+/);
    expect(body).toContain('name="file"; filename="apodeixi.pdf"');
    expect(body).toContain('Content-Type: application/pdf');
    expect(body).toContain('ΠΕΡΙΕΧΟΜΕΝΟ');
  });

  /**
   * Το `isPublic` επιστρέφει `false` από προεπιλογή — δεδομένα πελάτη μένουν
   * εσωτερικά, εκτός customer portal. Στέλνοντάς το ρητά θα ήταν θέμα χρόνου
   * να σταλεί κάποτε `true`· δεν στέλνεται καθόλου.
   */
  it('δεν στέλνει καθόλου πεδίο isPublic — το συνημμένο μένει εσωτερικό', async () => {
    let body = '';
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        body = rawRequestBody(this);
        return [200, UPLOADED];
      });

    const { client } = createHarness();
    const attachment = await client.uploadAttachment(
      TICKET_ID,
      fileWith('apodeixi.pdf'),
    );

    expect(body).not.toContain('isPublic');
    expect(attachment.isPublic).toBe(false);
  });

  it('πετά ZohoApiError σε ανύπαρκτο ticket (404 URL_NOT_FOUND) χωρίς επανάληψη', async () => {
    let calls = 0;
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .times(3)
      .reply(() => {
        calls += 1;
        return [
          404,
          { errorCode: 'URL_NOT_FOUND', message: 'The URL is not found' },
        ];
      });

    const { client } = createHarness();

    await expect(
      client.uploadAttachment(TICKET_ID, fileWith('apodeixi.pdf')),
    ).rejects.toBeInstanceOf(ZohoApiError);
    expect(calls).toBe(1);
  });

  it('καθαρίζει path traversal και newlines από το όνομα που ήρθε με το email', async () => {
    let body = '';
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        body = rawRequestBody(this);
        return [200, UPLOADED];
      });

    const { client } = createHarness();
    await client.uploadAttachment(
      TICKET_ID,
      fileWith(
        `../../etc/passwd${String.fromCharCode(13, 10)}Content-Disposition: form-data; name="isPublic"`,
      ),
    );

    expect(body).toContain('filename="passwd Content-Disposition: form-data;');
    expect(body).not.toContain('../../etc');
    expect(body).not.toContain('name="isPublic"');
  });

  /**
   * Το ίδιο `FormData` ταξιδεύει και στη δεύτερη προσπάθεια. Αν τα parts του
   * ήταν streams, το Desk θα έπαιρνε **άδειο** αρχείο με 200 OK — αποτυχία
   * αόρατη και στον client και στα logs.
   */
  it('ξαναστέλνει ακέραιο το αρχείο στην επανάληψη μετά από 429', async () => {
    const bodies: string[] = [];
    let call = 0;
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .times(2)
      .reply(function reply() {
        bodies.push(rawRequestBody(this));
        call += 1;
        return call === 1
          ? [429, { message: 'rate limited' }, { 'Retry-After': '0' }]
          : [200, UPLOADED];
      });

    const { client } = createHarness();

    await expect(
      client.uploadAttachment(TICKET_ID, fileWith('apodeixi.pdf')),
    ).resolves.toEqual(UPLOADED);

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain('name="file"; filename="apodeixi.pdf"');
      expect(body).toContain('ΠΕΡΙΕΧΟΜΕΝΟ');
    }
  });

  it('δίνει όνομα σε αρχείο που ήρθε χωρίς κανένα', async () => {
    let body = '';
    nock(DESK_HOST)
      .post(ATTACHMENTS_PATH)
      .reply(function reply() {
        body = rawRequestBody(this);
        return [200, UPLOADED];
      });

    const { client } = createHarness();
    await client.uploadAttachment(TICKET_ID, fileWith('   '));

    expect(body).toContain('filename="attachment"');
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

/**
 * D31/T76: το `priority` δεν είναι σταθερά του Desk αλλά picklist που κάθε org
 * παραμετροποιεί. Το fixture `organization-fields-tickets.json` γράφτηκε από
 * **ζωντανή** απάντηση του demo org `919565358` (2026-07-31): το κλειδί κάθε
 * επιτρεπτής τιμής είναι το `value`, όχι το `name` ούτε σκέτο string.
 */
describe('ZohoDeskClient — listTicketPriorities', () => {
  it('βγάζει τις επιτρεπτές τιμές του picklist priority από την απάντηση του Desk', async () => {
    nock(DESK_HOST, { reqheaders: { orgId: ORG_ID } })
      .get('/api/v1/organizationFields')
      .query({ module: 'tickets' })
      .reply(200, fixture('organization-fields-tickets.json'));

    const { client } = createHarness();

    await expect(client.listTicketPriorities()).resolves.toEqual([
      'High',
      'Medium',
      'Normal',
    ]);
  });

  /** Ίδιο μονοπάτι με το `listDepartments(orgId)`: το UI αλλάζει org πριν σωθεί. */
  it('στέλνει το orgId της παραμέτρου, όχι της αποθηκευμένης ρύθμισης', async () => {
    nock(DESK_HOST, { reqheaders: { orgId: '919565358' } })
      .get('/api/v1/organizationFields')
      .query({ module: 'tickets' })
      .reply(200, fixture('organization-fields-tickets.json'));

    const { client } = createHarness();

    await expect(
      client.listTicketPriorities('919565358'),
    ).resolves.toHaveLength(3);
  });

  /**
   * «Δεν ξέρω» δεν είναι «όλα άκυρα» (D19): ένα org που δεν εκθέτει το
   * picklist δεν είναι σπασμένο, οπότε ο client επιστρέφει κενή λίστα και
   * αφήνει τον controller να αποφασίσει.
   */
  it('πεδίο priority απόν → κενή λίστα, όχι σφάλμα', async () => {
    nock(DESK_HOST)
      .get('/api/v1/organizationFields')
      .query({ module: 'tickets' })
      .reply(200, { data: [{ apiName: 'subject', type: 'Text' }] });

    const { client } = createHarness();

    await expect(client.listTicketPriorities()).resolves.toEqual([]);
  });

  it('πεδίο priority χωρίς allowedValues → κενή λίστα', async () => {
    nock(DESK_HOST)
      .get('/api/v1/organizationFields')
      .query({ module: 'tickets' })
      .reply(200, { data: [{ apiName: 'Priority', type: 'Picklist' }] });

    const { client } = createHarness();

    await expect(client.listTicketPriorities()).resolves.toEqual([]);
  });

  it('πετά ZohoApiError σε αποτυχία — ίδιο μοτίβο με τις υπόλοιπες μεθόδους', async () => {
    nock(DESK_HOST)
      .get('/api/v1/organizationFields')
      .query({ module: 'tickets' })
      .times(5)
      .reply(500);

    const { client } = createHarness();

    await expect(client.listTicketPriorities()).rejects.toBeInstanceOf(
      ZohoApiError,
    );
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
