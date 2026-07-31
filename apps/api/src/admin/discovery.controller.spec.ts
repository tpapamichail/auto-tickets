import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import type { LlmModelOption } from '@auto-tickets/shared';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { ZohoApiError } from '../common/errors/domain-errors';
import { AppConfigService } from '../config/app-config.service';
import { ZohoDeskClient } from '../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import { BearerGuard } from './bearer.guard';
import {
  DISCOVERY_CACHE_TTL_MS,
  DiscoveryController,
} from './discovery.controller';

const ADMIN_TOKEN = 'super-secret-admin-token-1234';

const ACCOUNTS = [
  {
    accountId: 'ACC-1',
    primaryEmail: 'thomas@pointer.gr',
    displayName: 'thomaspb',
  },
  { accountId: 'ACC-2', primaryEmail: 'support@pointer.gr', displayName: '' },
];

const FOLDERS = [
  { folderId: 'F-1', name: 'Inbox', path: '/Inbox', type: 'Inbox' },
  { folderId: 'F-2', name: 'Review', path: '/Review', type: 'Personal' },
];

const LABELS = [
  { labelId: 'L-1', name: 'Χρειάζεται προσοχή' },
  { labelId: 'L-2', name: 'Έγινε ticket' },
];

const ORGANIZATIONS = [
  { id: '660405058', name: 'Pointer' },
  { id: '919565358', name: 'pointergr1774953979901' },
];

const DEPARTMENTS = [
  { id: 'DEP-1', name: 'Support', isDefault: true },
  { id: 'DEP-2', name: 'Sales', isDefault: false },
];

/** Το picklist `priority` του demo org, όπως το είδε ζωντανά το T76. */
const PRIORITIES = ['High', 'Medium', 'Normal'];

const MODELS = [
  {
    id: 'vendor/model-x',
    name: 'Vendor: Model X',
    supportedParameters: ['tools', 'structured_outputs'],
    // USD **ανά token**, σε strings — έτσι ακριβώς το δίνει το OpenRouter.
    pricing: { prompt: '0.000003', completion: '0.000015' },
    outputModalities: ['text'],
  },
  {
    id: 'vendor/legacy',
    name: 'Vendor: Legacy',
    supportedParameters: [],
    pricing: null,
    outputModalities: null,
  },
];

interface ErrorBody {
  statusCode: number;
  message: string;
}

describe('DiscoveryController', () => {
  let app: INestApplication<App>;

  let listAccounts: jest.Mock;
  let listFolders: jest.Mock;
  let listLabels: jest.Mock;
  let listOrganizations: jest.Mock;
  let listDepartments: jest.Mock;
  let listTicketPriorities: jest.Mock;
  let listModels: jest.Mock;

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  beforeEach(async () => {
    listAccounts = jest.fn().mockResolvedValue(ACCOUNTS);
    listFolders = jest.fn().mockResolvedValue(FOLDERS);
    listLabels = jest.fn().mockResolvedValue(LABELS);
    listOrganizations = jest.fn().mockResolvedValue(ORGANIZATIONS);
    listDepartments = jest.fn().mockResolvedValue(DEPARTMENTS);
    listTicketPriorities = jest.fn().mockResolvedValue(PRIORITIES);
    listModels = jest.fn().mockResolvedValue(MODELS);

    const moduleRef = await Test.createTestingModule({
      controllers: [DiscoveryController],
      providers: [
        BearerGuard,
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: ADMIN_TOKEN },
        },
        {
          provide: ZohoMailClient,
          useValue: { listAccounts, listFolders, listLabels },
        },
        {
          provide: ZohoDeskClient,
          useValue: {
            listOrganizations,
            listDepartments,
            listTicketPriorities,
          },
        },
        { provide: OpenRouterClient, useValue: { listModels } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  describe('αυθεντικοποίηση', () => {
    it.each([
      '/admin/discovery/mail/accounts',
      '/admin/discovery/mail/folders',
      '/admin/discovery/mail/labels',
      '/admin/discovery/desk/organizations',
      '/admin/discovery/desk/departments',
      '/admin/discovery/desk/priorities',
      '/admin/discovery/llm/models',
    ])('χωρίς bearer → 401 (%s)', async (path) => {
      await request(app.getHttpServer()).get(path).expect(401);
    });
  });

  describe('GET /admin/discovery/mail/accounts', () => {
    it('επιστρέφει { id, name, primaryEmail }', async () => {
      const response = await get('/admin/discovery/mail/accounts').expect(200);

      expect(response.body).toEqual([
        { id: 'ACC-1', name: 'thomaspb', primaryEmail: 'thomas@pointer.gr' },
        {
          // Χωρίς displayName, το email είναι η μόνη ετικέτα που αναγνωρίζει
          // ο χρήστης — κενό όνομα στη λίστα δεν επιλέγεται.
          id: 'ACC-2',
          name: 'support@pointer.gr',
          primaryEmail: 'support@pointer.gr',
        },
      ]);
    });
  });

  describe('GET /admin/discovery/mail/folders', () => {
    it('επιστρέφει { id, path, name }', async () => {
      const response = await get('/admin/discovery/mail/folders').expect(200);

      expect(response.body).toEqual([
        { id: 'F-1', path: '/Inbox', name: 'Inbox' },
        { id: 'F-2', path: '/Review', name: 'Review' },
      ]);
      expect(listFolders).toHaveBeenCalledWith(undefined);
    });

    it('περνά το ?accountId= στον client — οι φάκελοι εξαρτώνται από τον λογαριασμό', async () => {
      await get('/admin/discovery/mail/folders?accountId=ACC-9').expect(200);

      expect(listFolders).toHaveBeenCalledWith('ACC-9');
    });
  });

  describe('GET /admin/discovery/mail/labels', () => {
    it('επιστρέφει { id, name }', async () => {
      const response = await get('/admin/discovery/mail/labels').expect(200);

      expect(response.body).toEqual([
        { id: 'L-1', name: 'Χρειάζεται προσοχή' },
        { id: 'L-2', name: 'Έγινε ticket' },
      ]);
      expect(listLabels).toHaveBeenCalledWith(undefined);
    });

    it('περνά το ?accountId= στον client — οι ετικέτες εξαρτώνται από τον λογαριασμό', async () => {
      await get('/admin/discovery/mail/labels?accountId=ACC-9').expect(200);

      expect(listLabels).toHaveBeenCalledWith('ACC-9');
    });
  });

  describe('GET /admin/discovery/desk', () => {
    it('organizations → { id, name, accessible }', async () => {
      const response = await get('/admin/discovery/desk/organizations').expect(
        200,
      );

      // Το `listDepartments` mock πετυχαίνει για κάθε orgId — άρα και τα δύο
      // orgs βγαίνουν accessible: true.
      expect(response.body).toEqual(
        ORGANIZATIONS.map((organization) => ({
          ...organization,
          accessible: true,
        })),
      );
      expect(listDepartments).toHaveBeenCalledWith('660405058');
      expect(listDepartments).toHaveBeenCalledWith('919565358');
    });

    it('departments → { id, name, isDefault }', async () => {
      const response = await get('/admin/discovery/desk/departments').expect(
        200,
      );

      expect(response.body).toEqual(DEPARTMENTS);
      expect(listDepartments).toHaveBeenCalledWith(undefined);
    });

    it('περνά το ?orgId= ώστε το UI να δείχνει τμήματα πριν σωθεί το org', async () => {
      await get('/admin/discovery/desk/departments?orgId=919565358').expect(
        200,
      );

      expect(listDepartments).toHaveBeenCalledWith('919565358');
    });

    /**
     * D31/T76: το `priority` είναι picklist του org, όχι σταθερά. Ο χειριστής
     * επιλέγει τιμή από λίστα αντί να την πληκτρολογεί — ένα τυπογραφικό εκεί
     * απορρίπτει **κάθε** `createTicket`.
     */
    it('priorities → οι επιτρεπτές τιμές του picklist, ως επιλογές', async () => {
      const response = await get('/admin/discovery/desk/priorities').expect(
        200,
      );

      expect(response.body).toEqual([
        { value: 'High' },
        { value: 'Medium' },
        { value: 'Normal' },
      ]);
      expect(listTicketPriorities).toHaveBeenCalledWith(undefined);
    });

    it('περνά το ?orgId= ώστε το UI να δείχνει τιμές πριν σωθεί το org', async () => {
      await get('/admin/discovery/desk/priorities?orgId=919565358').expect(200);

      expect(listTicketPriorities).toHaveBeenCalledWith('919565358');
    });

    it('δεύτερη κλήση στις προτεραιότητες εξυπηρετείται από το cache', async () => {
      await get('/admin/discovery/desk/priorities').expect(200);
      const second = await get('/admin/discovery/desk/priorities').expect(200);

      expect(listTicketPriorities).toHaveBeenCalledTimes(1);
      expect(second.body).toEqual([
        { value: 'High' },
        { value: 'Medium' },
        { value: 'Normal' },
      ]);
    });

    /** Κανόνας 1 του controller: καμία αποτυχία δεν γίνεται κενή λίστα. */
    it('αποτυχία του Desk → 502 με ρητή αιτία, ποτέ κενή λίστα', async () => {
      listTicketPriorities.mockRejectedValue(new Error('boom'));

      const response = await get('/admin/discovery/desk/priorities').expect(
        502,
      );

      expect((response.body as ErrorBody).message).toMatch(/Zoho Desk/);
    });
  });

  /**
   * T35: «δεν έχει πρόσβαση» (`403`, βέβαιο) και «δεν απάντησε»
   * (timeout/δίκτυο/`5xx`, άγνωστο) δεν είναι το ίδιο πράγμα — ίδιο σκεπτικό
   * με το «μπλοκάρει μόνο το βέβαιο όχι» του D19.
   */
  describe('προσβασιμότητα των orgs (T35)', () => {
    it('org με 403 → accessible: false, το endpoint γυρίζει 200', async () => {
      listDepartments.mockImplementation((orgId: string) =>
        orgId === '660405058'
          ? Promise.reject(
              new ZohoApiError({
                service: 'DESK',
                method: 'GET',
                endpoint: '/api/v1/departments',
                status: 403,
                attempts: 1,
              }),
            )
          : Promise.resolve(DEPARTMENTS),
      );

      const response = await get('/admin/discovery/desk/organizations').expect(
        200,
      );

      expect(response.body).toEqual([
        { id: '660405058', name: 'Pointer', accessible: false },
        {
          id: '919565358',
          name: 'pointergr1774953979901',
          accessible: true,
        },
      ]);
    });

    it('org που δεν απαντά (timeout/δίκτυο) → accessible: null, όχι false', async () => {
      listDepartments.mockImplementation((orgId: string) =>
        orgId === '660405058'
          ? Promise.reject(
              new ZohoApiError({
                service: 'DESK',
                method: 'GET',
                endpoint: '/api/v1/departments',
                status: null, // καμία απάντηση — δίκτυο/timeout
                attempts: 3,
              }),
            )
          : Promise.resolve(DEPARTMENTS),
      );

      const response = await get('/admin/discovery/desk/organizations').expect(
        200,
      );

      expect(response.body).toEqual([
        { id: '660405058', name: 'Pointer', accessible: null },
        {
          id: '919565358',
          name: 'pointergr1774953979901',
          accessible: true,
        },
      ]);
    });

    it('απάντηση εκτός 403 (π.χ. 500) → accessible: null, δεν δηλώνεται βέβαιο όχι', async () => {
      listDepartments.mockImplementation((orgId: string) =>
        orgId === '660405058'
          ? Promise.reject(
              new ZohoApiError({
                service: 'DESK',
                method: 'GET',
                endpoint: '/api/v1/departments',
                status: 500,
                attempts: 2,
              }),
            )
          : Promise.resolve(DEPARTMENTS),
      );

      const response = await get('/admin/discovery/desk/organizations').expect(
        200,
      );

      expect(
        (response.body as { id: string; accessible: boolean | null }[]).find(
          (organization) => organization.id === '660405058',
        )?.accessible,
      ).toBeNull();
    });

    it('αποτυχία του listOrganizations() παραμένει 502, όχι ο έλεγχος ανά org', async () => {
      listOrganizations.mockRejectedValue(new Error('boom'));

      await get('/admin/discovery/desk/organizations').expect(502);

      expect(listDepartments).not.toHaveBeenCalled();
    });

    it('ελέγχει την προσβασιμότητα παράλληλα, όχι σειριακά', async () => {
      let releaseFirst: () => void = () => {};
      let releaseSecond: () => void = () => {};
      listDepartments
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseFirst = () => resolve(DEPARTMENTS);
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseSecond = () => resolve(DEPARTMENTS);
            }),
        );

      // `.end()` στέλνει το αίτημα **αμέσως** — σε αντίθεση με το thenable
      // `Test` του supertest, που δεν ξεκινά το request μέχρι να γίνει
      // `await`/`.then()` πάνω του (επιβεβαιωμένο εμπειρικά).
      const responded = new Promise<{ status: number }>((resolve, reject) => {
        get('/admin/discovery/desk/organizations').end((err, res) => {
          if (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          } else {
            resolve(res);
          }
        });
      });

      // Δώσε χρόνο στο event loop ώστε να τρέξει η σύγχρονη αρχή και των
      // δύο κλήσεων — με ανώτατο όριο, ώστε ένας σειριακός έλεγχος (`for` με
      // `await`) να αποτύχει καθαρά αντί να κρεμάσει το test.
      await new Promise<void>((resolve) => {
        let attempts = 0;
        const check = (): void => {
          attempts += 1;
          if (listDepartments.mock.calls.length >= 2 || attempts > 40) {
            resolve();
            return;
          }
          setTimeout(check, 5);
        };
        check();
      });
      expect(listDepartments).toHaveBeenCalledTimes(2);

      releaseFirst();
      releaseSecond();
      expect((await responded).status).toBe(200);
    });
  });

  describe('GET /admin/discovery/llm/models', () => {
    /**
     * Τα ασύμβατα μοντέλα **δεν** φιλτράρονται: το UI τα δείχνει
     * απενεργοποιημένα με εξήγηση. Ένα μοντέλο που λείπει από τη λίστα
     * διαβάζεται ως σφάλμα του συστήματος, όχι ως ασυμβατότητα (D10).
     */
    it('επιστρέφει ΟΛΑ τα μοντέλα, με σημαία supportsStructuredOutputs', async () => {
      const response = await get('/admin/discovery/llm/models').expect(200);

      expect(response.body).toEqual([
        {
          id: 'vendor/model-x',
          name: 'Vendor: Model X',
          supportsStructuredOutputs: true,
          pricing: {
            promptPerMillionUsd: 3,
            completionPerMillionUsd: 15,
          },
        },
        {
          id: 'vendor/legacy',
          name: 'Vendor: Legacy',
          supportsStructuredOutputs: false,
          pricing: null,
        },
      ]);
    });

    /**
     * Το OpenRouter τιμολογεί **ανά token**· ο χειριστής σκέφτεται ανά
     * εκατομμύριο. Η μετατροπή γίνεται εδώ, μία φορά, όπως και η σημαία του
     * D10 — ο client μένει χαζός (κανόνας 2).
     */
    it('μετατρέπει την τιμή ανά token σε τιμή ανά εκατομμύριο tokens', async () => {
      listModels.mockResolvedValue([
        {
          id: 'vendor/cheap',
          name: 'Vendor: Cheap',
          supportedParameters: ['structured_outputs'],
          pricing: { prompt: '0.00000006', completion: '0.00000024' },
        },
      ]);

      const response = await get('/admin/discovery/llm/models').expect(200);

      expect((response.body as LlmModelOption[])[0]?.pricing).toEqual({
        promptPerMillionUsd: 0.06,
        completionPerMillionUsd: 0.24,
      });
    });

    /**
     * Το `0` είναι **τιμή**, όχι απουσία: δωρεάν μοντέλο. Αν το γυρίζαμε
     * `null` θα κρύβαμε ακριβώς την πληροφορία που ενδιαφέρει περισσότερο.
     */
    it('κρατά το μηδέν ως μηδέν — δωρεάν μοντέλο δεν είναι άγνωστο κόστος', async () => {
      listModels.mockResolvedValue([
        {
          id: 'vendor/free',
          name: 'Vendor: Free',
          supportedParameters: ['structured_outputs'],
          pricing: { prompt: '0', completion: '0' },
        },
      ]);

      const response = await get('/admin/discovery/llm/models').expect(200);

      expect((response.body as LlmModelOption[])[0]?.pricing).toEqual({
        promptPerMillionUsd: 0,
        completionPerMillionUsd: 0,
      });
    });

    /**
     * Ημιτελές ή μη αριθμητικό pricing γίνεται `null` — ποτέ `0`. Το `0`
     * σημαίνει «δωρεάν» και είναι άλλη πληροφορία από «δεν ξέρουμε» (ίδιο
     * σκεπτικό με το τριών-τιμών `accessible` των orgs).
     */
    it.each([
      ['απόν pricing', undefined],
      ['κενό pricing', {}],
      ['μόνο prompt', { prompt: '0.000003' }],
      ['μόνο completion', { completion: '0.000015' }],
      ['μη αριθμητικό', { prompt: 'δωρεάν', completion: '0.000015' }],
      ['κενό string', { prompt: '', completion: '0.000015' }],
      ['μη πεπερασμένο', { prompt: 'Infinity', completion: '0.000015' }],
    ])(
      'δίνει pricing null όταν η τιμολόγηση δεν διαβάζεται (%s)',
      async (_label, pricing) => {
        listModels.mockResolvedValue([
          {
            id: 'vendor/x',
            name: 'Vendor: X',
            supportedParameters: ['structured_outputs'],
            pricing: pricing ?? null,
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect((response.body as LlmModelOption[])[0]?.pricing).toBeNull();
      },
    );

    /**
     * Το `output_modalities` του OpenRouter δείχνει image/audio generators
     * και auto-routers που δηλώνουν `structured_outputs` όπως ένα κανονικό
     * LLM κειμένου (π.χ. «Nano Banana 2», `["image","text"]`). Αυτά **δεν**
     * είναι υποψήφια ποτέ — φιλτράρονται έξω, σε αντίθεση με τα ασύμβατα
     * (κανόνας 2) που μένουν ορατά απενεργοποιημένα.
     */
    describe('φιλτράρισμα μη-κειμένου μοντέλων', () => {
      it('κόβει μοντέλο εικόνας (output_modalities: ["image","text"])', async () => {
        listModels.mockResolvedValue([
          {
            id: 'google/nano-banana-2',
            name: 'Nano Banana 2',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: ['image', 'text'],
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect(response.body).toEqual([]);
      });

      it('κόβει μοντέλο ήχου (output_modalities: ["text","audio"])', async () => {
        listModels.mockResolvedValue([
          {
            id: 'openai/gpt-audio',
            name: 'GPT Audio',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: ['text', 'audio'],
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect(response.body).toEqual([]);
      });

      it('κρατά μοντέλο κειμένου (output_modalities: ["text"])', async () => {
        listModels.mockResolvedValue([
          {
            id: 'vendor/text-only',
            name: 'Vendor: Text Only',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: ['text'],
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect(response.body).toHaveLength(1);
        expect((response.body as LlmModelOption[])[0]?.id).toBe(
          'vendor/text-only',
        );
      });

      it('κρατά μοντέλο χωρίς architecture — άγνωστο δεν είναι απόδειξη όχι', async () => {
        listModels.mockResolvedValue([
          {
            id: 'vendor/unknown-architecture',
            name: 'Vendor: Unknown Architecture',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: null,
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect(response.body).toHaveLength(1);
        expect((response.body as LlmModelOption[])[0]?.id).toBe(
          'vendor/unknown-architecture',
        );
      });

      it('κρατά μοντέλο με κενό output_modalities', async () => {
        listModels.mockResolvedValue([
          {
            id: 'vendor/empty-modalities',
            name: 'Vendor: Empty Modalities',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: [],
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);

        expect(response.body).toHaveLength(1);
        expect((response.body as LlmModelOption[])[0]?.id).toBe(
          'vendor/empty-modalities',
        );
      });

      /**
       * Το κριτήριο «παράγει κείμενο» (`includes('text')`) είναι λάθος: το
       * Nano Banana 2 παράγει και κείμενο μαζί με εικόνα. Το σωστό κριτήριο
       * είναι «παράγει **μόνο** κείμενο» — αυτό το test αποτυγχάνει ρητά αν
       * κάποιος γυρίσει το φίλτρο σε `includes('text')`.
       */
      it('δεν πιάνει το κριτήριο ανάποδα — includes("text") θα περνούσε λάθος το Nano Banana', async () => {
        listModels.mockResolvedValue([
          {
            id: 'google/nano-banana-2',
            name: 'Nano Banana 2',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: ['image', 'text'],
          },
          {
            id: 'vendor/text-only',
            name: 'Vendor: Text Only',
            supportedParameters: ['structured_outputs'],
            pricing: null,
            outputModalities: ['text'],
          },
        ]);

        const response = await get('/admin/discovery/llm/models').expect(200);
        const ids = (response.body as LlmModelOption[]).map(
          (model) => model.id,
        );

        expect(ids).toEqual(['vendor/text-only']);
      });
    });
  });

  describe('αποτυχία → 502, ποτέ κενή λίστα', () => {
    it('αποτυχία του Zoho Mail → 502 με σαφή αιτία', async () => {
      listAccounts.mockRejectedValue(
        new ZohoApiError({
          service: 'MAIL',
          method: 'GET',
          endpoint: '/api/accounts',
          status: 401,
          attempts: 2,
        }),
      );

      const response = await get('/admin/discovery/mail/accounts').expect(502);
      const body = response.body as ErrorBody;

      expect(body.message).toMatch(/Zoho Mail/);
      expect(body.message).toMatch(/401/);
    });

    it('αποτυχία του listLabels → 502, ποτέ κενή λίστα', async () => {
      listLabels.mockRejectedValue(
        new ZohoApiError({
          service: 'MAIL',
          method: 'GET',
          endpoint: '/api/accounts/ACC-1/labels',
          status: 401,
          attempts: 2,
        }),
      );

      const response = await get('/admin/discovery/mail/labels').expect(502);

      expect((response.body as ErrorBody).message).toMatch(/Zoho Mail/);
    });

    it('αποτυχία του Zoho Desk → 502', async () => {
      listOrganizations.mockRejectedValue(new Error('boom'));

      const response = await get('/admin/discovery/desk/organizations').expect(
        502,
      );

      expect((response.body as ErrorBody).message).toMatch(/Zoho Desk/);
    });

    it('αποτυχία του OpenRouter → 502', async () => {
      listModels.mockRejectedValue(new Error('HTTP 500'));

      const response = await get('/admin/discovery/llm/models').expect(502);

      expect((response.body as ErrorBody).message).toMatch(/OpenRouter/);
    });

    it('το μήνυμα σφάλματος δεν κουβαλά το κείμενο του υποκείμενου σφάλματος', async () => {
      listModels.mockRejectedValue(new Error('key sk-or-v1-μυστικό'));

      const response = await get('/admin/discovery/llm/models').expect(502);

      expect(JSON.stringify(response.body)).not.toContain('sk-or-v1');
    });
  });

  describe('cache 60 δευτερολέπτων', () => {
    it('δεύτερη κλήση μέσα στο παράθυρο δεν ξαναχτυπά το Zoho', async () => {
      await get('/admin/discovery/mail/accounts').expect(200);
      const second = await get('/admin/discovery/mail/accounts').expect(200);

      expect(listAccounts).toHaveBeenCalledTimes(1);
      expect(second.body).toEqual([
        { id: 'ACC-1', name: 'thomaspb', primaryEmail: 'thomas@pointer.gr' },
        {
          id: 'ACC-2',
          name: 'support@pointer.gr',
          primaryEmail: 'support@pointer.gr',
        },
      ]);
    });

    it('δεύτερη κλήση στις ετικέτες μέσα στο παράθυρο δεν ξαναχτυπά το Zoho', async () => {
      await get('/admin/discovery/mail/labels').expect(200);
      await get('/admin/discovery/mail/labels').expect(200);

      expect(listLabels).toHaveBeenCalledTimes(1);
    });

    it('διαφορετική παράμετρος → ξεχωριστή εγγραφή cache', async () => {
      await get('/admin/discovery/mail/folders?accountId=ACC-1').expect(200);
      await get('/admin/discovery/mail/folders?accountId=ACC-2').expect(200);

      expect(listFolders).toHaveBeenCalledTimes(2);
    });

    it('το cache λήγει μετά τα 60 δευτερόλεπτα', async () => {
      // Το ρολόι παγώνει **πριν** την πρώτη κλήση, όχι μετά: το `expiresAt`
      // γράφεται με το `Date.now()` της στιγμής που απαντά ο handler, και σε
      // φορτωμένο μηχάνημα αυτό είναι μερικά ms μετά το `start` — οπότε το
      // «λήξη +1ms» του δεύτερου βήματος έπεφτε ακόμη μέσα στο παράθυρο και το
      // test έσπαγε ανάλογα με την ταχύτητα της μηχανής.
      const start = Date.now();
      const now = jest.spyOn(Date, 'now').mockReturnValue(start);

      await get('/admin/discovery/desk/departments').expect(200);

      now.mockReturnValue(start + DISCOVERY_CACHE_TTL_MS + 1);
      await get('/admin/discovery/desk/departments').expect(200);

      expect(listDepartments).toHaveBeenCalledTimes(2);
    });

    /** Μια αποτυχία δεν επιτρέπεται να «κολλήσει» για ένα λεπτό. */
    it('η αποτυχία δεν μπαίνει στο cache', async () => {
      listOrganizations.mockRejectedValueOnce(new Error('boom'));

      await get('/admin/discovery/desk/organizations').expect(502);
      await get('/admin/discovery/desk/organizations').expect(200);

      expect(listOrganizations).toHaveBeenCalledTimes(2);
    });
  });
});
