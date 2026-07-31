import { INestApplication } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Connection } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';

import { OpenRouterClient } from '../src/classification/llm/openrouter.client';
import { AppConfigService } from '../src/config/app-config.service';
import { ReadinessService } from '../src/config/readiness.service';
import {
  SETTINGS_DEFINITION,
  SETTING_KEYS,
} from '../src/config/settings.schema';
import { SettingsService } from '../src/config/settings.service';
import { DiscoveryController } from '../src/admin/discovery.controller';
import { SettingsController } from '../src/admin/settings.controller';
import { BearerGuard } from '../src/admin/bearer.guard';
import { MetricsService } from '../src/metrics/metrics.service';
import { PersistenceModule } from '../src/persistence/persistence.module';
import { ZohoDeskClient } from '../src/zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../src/zoho/mail/zoho-mail.client';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';

/** Ένα «secret» που δεν είναι στη βάση (D17) και δεν πρέπει να διαρρεύσει. */
const BOOTSTRAP_SECRET = 'sk-or-v1-δεν-πρέπει-να-φανεί-ποτέ';

interface SettingsViewBody {
  values: Record<string, unknown>;
  version: number;
  resolvedFrom: Record<string, string>;
  ready: boolean;
  problems: { code: string; setting: string; detail: string }[];
}

interface ErrorBody {
  statusCode: number;
  message?: string;
  errors?: { setting: string; message: string }[];
  problems?: { code: string; setting: string; detail: string }[];
  expectedVersion?: number;
  currentVersion?: number | null;
}

interface HistoryBody {
  entries: {
    version: number;
    changes: {
      key: string;
      from: unknown;
      to: unknown;
      fromSource: string;
    }[];
    changedAt: string;
    changedBy: string;
  }[];
}

/**
 * Η λίστα τμημάτων του `.env` (T37) — αποδεικνύει ότι το env fallback του D17
 * δουλεύει και για λίστα **αντικειμένων**, όχι μόνο για scalars και strings.
 */
const ENV_DEPARTMENT = {
  key: 'legacy',
  label: 'Παλιό τμήμα',
  description: 'Ήρθε από το .env και υπερισχύεται από ό,τι γραφτεί στη βάση.',
  zohoDepartmentId: 'DEP-1',
};

/** Οι υποχρεωτικές ρυθμίσεις, όπως θα τις έστελνε η φόρμα με ένα PUT. */
const FULL_CONFIG = {
  zohoMailAccountId: 'ACC-1',
  zohoMailInboxFolderId: 'F-inbox',
  zohoMailReviewFolderId: 'F-review',
  zohoMailTicketedFolderId: 'F-ticketed',
  zohoMailSkippedFolderId: 'F-skipped',
  zohoDeskOrgId: 'ORG-1',
  zohoDeskDefaultDepartmentId: 'DEP-1',
  openRouterModel: 'vendor/model-x',
};

/**
 * **End-to-end του API ρυθμίσεων** (T31) — το συμβόλαιο πάνω στο οποίο θα
 * χτιστεί το Nuxt UI, πάνω σε αληθινή Mongo.
 *
 * Τι είναι πραγματικό και τι όχι:
 *
 * - **Mongo: `MongoMemoryReplSet`.** Replica set επειδή το `save()` γράφει
 *   ρύθμιση και ιστορικό μέσα σε transaction (T32) — σε standalone instance
 *   κάθε PUT θα έσκαγε. Ό,τι γράφεται ελέγχεται με αληθινές αναγνώσεις.
 * - **`SettingsService`, `ReadinessService`, repositories: πραγματικά.** Η
 *   αλυσίδα Mongo → env → default, το optimistic locking και το ιστορικό
 *   είναι ακριβώς αυτό που ελέγχεται εδώ.
 * - **Zoho / OpenRouter: stubs.** Είναι τα σύνορα του συστήματος· πραγματικές
 *   κλήσεις θα σήμαιναν χρέωση tokens σε κάθε `pnpm test:e2e`.
 */
describe('API ρυθμίσεων (e2e)', () => {
  let mongod: MongoMemoryReplSet;
  let connection: Connection;
  let app: INestApplication<App>;

  let verifyFolders: jest.Mock;
  let verifyModel: jest.Mock;
  let listAccounts: jest.Mock;
  let listFolders: jest.Mock;
  let listOrganizations: jest.Mock;
  let listDepartments: jest.Mock;
  let listTicketPriorities: jest.Mock;
  let listModels: jest.Mock;

  /** Οι τιμές του περιβάλλοντος πριν τα tests — επιστρέφονται στο τέλος. */
  const savedEnv = new Map<string, string | undefined>();

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const put = (body: unknown) =>
    request(app.getHttpServer())
      .put('/admin/settings')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send(body as object);

  const currentSettings = async (): Promise<SettingsViewBody> =>
    (await get('/admin/settings').expect(200)).body as SettingsViewBody;

  beforeAll(async () => {
    // Το περιβάλλον του runner δεν επιτρέπεται να καθορίζει το αποτέλεσμα: η
    // αλυσίδα του D17 διαβάζει `process.env`, οπότε το test ξεκινά από
    // **αρύθμιστο** σύστημα και ορίζει ρητά τη μία μεταβλητή που το αφορά.
    for (const key of SETTING_KEYS) {
      const name = SETTINGS_DEFINITION[key].env;
      savedEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    // Μία ρύθμιση από το `.env`: αποδεικνύει ότι το `resolvedFrom` ξεχωρίζει
    // env από βάση, και ότι η εγγραφή στη βάση την υπερισχύει.
    process.env.MAX_CONTENT_CHARS = '4321';
    process.env.ZOHO_DESK_DEPARTMENTS = JSON.stringify([ENV_DEPARTMENT]);

    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });

    verifyFolders = jest.fn().mockResolvedValue({ ok: true });
    verifyModel = jest.fn().mockResolvedValue({ supported: true });
    listAccounts = jest.fn().mockResolvedValue([
      {
        accountId: 'ACC-1',
        primaryEmail: 'thomas@pointer.gr',
        displayName: 'thomaspb',
      },
    ]);
    listFolders = jest
      .fn()
      .mockResolvedValue([
        { folderId: 'F-inbox', name: 'Inbox', path: '/Inbox', type: 'Inbox' },
      ]);
    listOrganizations = jest
      .fn()
      .mockResolvedValue([{ id: 'ORG-1', name: 'Pointer' }]);
    listDepartments = jest
      .fn()
      .mockResolvedValue([{ id: 'DEP-1', name: 'Support', isDefault: true }]);
    // Το picklist `priority` του demo org, όπως το είδε ζωντανά το T76 (D31).
    listTicketPriorities = jest
      .fn()
      .mockResolvedValue(['High', 'Medium', 'Normal']);
    listModels = jest.fn().mockResolvedValue([
      {
        id: 'vendor/model-x',
        name: 'Vendor: Model X',
        supportedParameters: ['structured_outputs'],
        // USD **ανά token**, σε strings — έτσι το δίνει το OpenRouter.
        pricing: { prompt: '0.000003', completion: '0.000015' },
      },
      {
        id: 'vendor/legacy',
        name: 'Vendor: Legacy',
        supportedParameters: [],
        pricing: null,
      },
    ]);

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      controllers: [SettingsController, DiscoveryController],
      providers: [
        BearerGuard,
        SettingsService,
        ReadinessService,
        {
          provide: AppConfigService,
          useValue: {
            adminBearerToken: ADMIN_TOKEN,
            openRouterApiKey: BOOTSTRAP_SECRET,
          },
        },
        {
          provide: ZohoMailClient,
          useValue: { verifyFolders, listAccounts, listFolders },
        },
        {
          provide: ZohoDeskClient,
          useValue: {
            listOrganizations,
            listDepartments,
            listTicketPriorities,
          },
        },
        {
          provide: OpenRouterClient,
          useValue: {
            verifyModelSupportsStructuredOutputs: verifyModel,
            listModels,
          },
        },
        {
          provide: MetricsService,
          useValue: {
            setSettingsReady: jest.fn(),
            recordSettingsProblem: jest.fn(),
          },
        },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    await connection.syncIndexes();

    app = moduleRef.createNestApplication();
    await app.init();
  }, 120_000);

  afterAll(async () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    delete process.env.MAX_CONTENT_CHARS;

    await app?.close();
    await connection?.close();
    await mongod?.stop();
  }, 30_000);

  /** Το D18 στην πράξη: το API απαντά **πριν** ρυθμιστεί οτιδήποτε. */
  describe('αρύθμιστο σύστημα', () => {
    it('το GET /admin/settings απαντά κανονικά και λέει τι λείπει', async () => {
      const body = await currentSettings();

      expect(body.version).toBe(0);
      expect(body.ready).toBe(false);
      expect(body.problems.map((problem) => problem.code)).toContain(
        'MISSING_SETTING',
      );
      expect(body.values.zohoMailAccountId).toBeUndefined();
    });

    it('το schema της φόρμας είναι διαθέσιμο πριν υπάρξει καμία ρύθμιση', async () => {
      const response = await get('/admin/settings/schema').expect(200);
      const body = response.body as { fields: { key: string }[] };

      expect(body.fields.map((field) => field.key)).toEqual([...SETTING_KEYS]);
    });

    it('το ιστορικό είναι κενό, όχι σφάλμα', async () => {
      const response = await get('/admin/settings/history').expect(200);

      expect((response.body as HistoryBody).entries).toEqual([]);
    });

    it('η τιμή του .env φαίνεται ως env, όχι ως db', async () => {
      const body = await currentSettings();

      expect(body.values.maxContentChars).toBe(4321);
      expect(body.resolvedFrom.maxContentChars).toBe('env');
      expect(body.resolvedFrom.shadowMode).toBe('default');
    });
  });

  describe('χωρίς bearer token', () => {
    it.each([
      '/admin/settings',
      '/admin/settings/schema',
      '/admin/settings/history',
      '/admin/discovery/mail/accounts',
      '/admin/discovery/mail/folders',
      '/admin/discovery/desk/organizations',
      '/admin/discovery/desk/departments',
      '/admin/discovery/desk/priorities',
      '/admin/discovery/llm/models',
    ])('GET %s → 401', async (path) => {
      await request(app.getHttpServer()).get(path).expect(401);
    });

    it('PUT /admin/settings → 401', async () => {
      await request(app.getHttpServer())
        .put('/admin/settings')
        .send({ values: {}, expectedVersion: 0 })
        .expect(401);
    });
  });

  describe('PUT που δεν περνά το validation δεν γράφει τίποτα', () => {
    it('άκυρος τύπος → 400 με το όνομα του πεδίου', async () => {
      const response = await put({
        values: { pollPageSize: 'πολλά' },
        expectedVersion: 0,
      }).expect(400);
      const body = response.body as ErrorBody;

      expect(body.errors?.[0].setting).toBe('pollPageSize');
      expect((await currentSettings()).version).toBe(0);
    });

    it('ανύπαρκτο folder id → 422 FOLDER_NOT_FOUND και καμία εγγραφή', async () => {
      verifyFolders.mockResolvedValueOnce({
        ok: false,
        reason: 'missing',
        missing: ['zohoMailReviewFolderId'],
        detail: 'Ο φάκελος 12345 δεν υπάρχει στον λογαριασμό.',
      });

      const response = await put({
        values: { ...FULL_CONFIG, zohoMailReviewFolderId: '12345' },
        expectedVersion: 0,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems?.[0]).toMatchObject({
        code: 'FOLDER_NOT_FOUND',
        setting: 'zohoMailReviewFolderId',
      });

      // Το επόμενο GET δίνει τις παλιές τιμές: τίποτα δεν γράφτηκε.
      const after = await currentSettings();
      expect(after.version).toBe(0);
      expect(after.values.zohoMailAccountId).toBeUndefined();
    });

    it('μοντέλο χωρίς structured_outputs → 422 MODEL_UNSUPPORTED', async () => {
      verifyModel.mockResolvedValueOnce({
        supported: false,
        reason: 'unsupported',
        detail: 'Το μοντέλο "vendor/weak" δεν υποστηρίζει structured_outputs.',
      });

      const response = await put({
        values: { openRouterModel: 'vendor/weak' },
        expectedVersion: 0,
      }).expect(422);

      expect((response.body as ErrorBody).problems?.[0].code).toBe(
        'MODEL_UNSUPPORTED',
      );
      expect((await currentSettings()).version).toBe(0);
    });

    it('ξεπερασμένο expectedVersion σε κενή βάση → 409', async () => {
      await put({ values: { shadowMode: false }, expectedVersion: 7 }).expect(
        409,
      );
    });
  });

  describe('επιτυχής PUT', () => {
    it('γράφει, αυξάνει το version και επιστρέφει το νέο snapshot', async () => {
      const response = await put({
        values: { ...FULL_CONFIG, shadowMode: false },
        expectedVersion: 0,
      }).expect(200);
      const body = response.body as SettingsViewBody;

      expect(body.version).toBe(1);
      expect(body.values.zohoMailAccountId).toBe('ACC-1');
      expect(body.values.shadowMode).toBe(false);
      expect(body.ready).toBe(true);
      expect(verifyFolders).toHaveBeenCalled();
      expect(verifyModel).toHaveBeenCalledWith('vendor/model-x');
      expect(listDepartments).toHaveBeenCalledWith('ORG-1');
    });

    it('το GET δείχνει τις νέες τιμές με resolvedFrom: db', async () => {
      const body = await currentSettings();

      expect(body.version).toBe(1);
      expect(body.values.zohoDeskOrgId).toBe('ORG-1');
      expect(body.resolvedFrom.zohoDeskOrgId).toBe('db');
      // Ό,τι δεν στάλθηκε δεν γράφτηκε: το env εξακολουθεί να ισχύει.
      expect(body.resolvedFrom.maxContentChars).toBe('env');
      expect(body.ready).toBe(true);
      expect(body.problems).toEqual([]);
    });

    it('το ιστορικό έχει την εγγραφή με τα πεδία που άλλαξαν', async () => {
      const response = await get('/admin/settings/history').expect(200);
      const body = response.body as HistoryBody;

      expect(body.entries).toHaveLength(1);
      expect(body.entries[0].version).toBe(1);
      expect(body.entries[0].changedBy).toBe('admin-api');

      const changed = body.entries[0].changes.map((change) => change.key);
      expect(changed).toContain('zohoMailAccountId');
      expect(changed).toContain('shadowMode');
    });

    it('δεύτερο PUT με το παλιό version → 409 με το τρέχον version', async () => {
      const response = await put({
        values: { shadowMode: true },
        expectedVersion: 0,
      }).expect(409);
      const body = response.body as ErrorBody;

      expect(body.expectedVersion).toBe(0);
      expect(body.currentVersion).toBe(1);
      expect((await currentSettings()).values.shadowMode).toBe(false);
    });

    it('PUT με το σωστό version περνά και δίνει version 2', async () => {
      const response = await put({
        values: { shadowMode: true },
        expectedVersion: 1,
      }).expect(200);

      expect((response.body as SettingsViewBody).version).toBe(2);
    });
  });

  /**
   * T35, μέρος Α: το `from` του ιστορικού είναι η **επιλυμένη** προηγούμενη
   * τιμή (db → env → default), όχι απλώς η αποθηκευμένη — end-to-end πάνω σε
   * αληθινή Mongo, με το `MAX_CONTENT_CHARS=4321` του env (T34-fixture) ως
   * πηγή. Τρέχει **μετά** το προηγούμενο section, στο τρέχον version (2) —
   * τα tests διαβάζουν το version δυναμικά αντί να το υποθέτουν.
   */
  describe('ιστορικό: from/fromSource (T35)', () => {
    it('πρώτη αλλαγή ρύθμισης από env, με ρητά την ίδια τιμή → γράφεται, from/fromSource δείχνουν το env', async () => {
      const before = await currentSettings();
      expect(before.resolvedFrom.maxContentChars).toBe('env');
      expect(before.values.maxContentChars).toBe(4321);

      // Ο χρήστης θέτει ρητά την τιμή που ήδη δίνει το .env — «κλειδώνει»
      // την τιμή στη βάση. Πρέπει να γραφεί, όχι να αγνοηθεί.
      const response = await put({
        values: { maxContentChars: 4321 },
        expectedVersion: before.version,
      }).expect(200);
      const after = response.body as SettingsViewBody;

      expect(after.version).toBe(before.version + 1);
      expect(after.resolvedFrom.maxContentChars).toBe('db');

      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const entry = history.entries.find((e) => e.version === after.version);
      const change = entry?.changes.find((c) => c.key === 'maxContentChars');

      expect(change).toEqual({
        key: 'maxContentChars',
        from: 4321,
        to: 4321,
        fromSource: 'env',
      });
    });

    it('πρώτη αλλαγή ρύθμισης χωρίς τιμή πουθενά → fromSource: default, from = η τιμή του default', async () => {
      const before = await currentSettings();
      expect(before.resolvedFrom.pollPageSize).toBe('default');
      // Δεν υπάρχει ούτε στη βάση ούτε στο env — 50 είναι το default του
      // `settings.schema.ts`, όχι μια αποθηκευμένη τιμή.
      expect(before.values.pollPageSize).toBe(50);

      const response = await put({
        values: { pollPageSize: 60 },
        expectedVersion: before.version,
      }).expect(200);
      const after = response.body as SettingsViewBody;

      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const entry = history.entries.find((e) => e.version === after.version);
      const change = entry?.changes.find((c) => c.key === 'pollPageSize');

      expect(change).toEqual({
        key: 'pollPageSize',
        from: 50,
        to: 60,
        fromSource: 'default',
      });
    });

    it('αλλαγή ρύθμισης που ήδη υπάρχει στη βάση → fromSource: db, συμπεριφορά αμετάβλητη', async () => {
      const before = await currentSettings();
      // Το shadowMode γράφτηκε ήδη στο προηγούμενο section.
      expect(before.resolvedFrom.shadowMode).toBe('db');
      const previousValue = before.values.shadowMode;

      const response = await put({
        values: { shadowMode: !previousValue },
        expectedVersion: before.version,
      }).expect(200);
      const after = response.body as SettingsViewBody;

      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const entry = history.entries.find((e) => e.version === after.version);
      const change = entry?.changes.find((c) => c.key === 'shadowMode');

      expect(change).toEqual({
        key: 'shadowMode',
        from: previousValue,
        to: !previousValue,
        fromSource: 'db',
      });
    });

    it('PUT με τιμή ίδια με την αποθηκευμένη → δεν γράφεται, το version μένει', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { shadowMode: before.values.shadowMode },
        expectedVersion: before.version,
      }).expect(200);

      expect((response.body as SettingsViewBody).version).toBe(before.version);
    });
  });

  /**
   * T37: η δυναμική λίστα τμημάτων, end-to-end. Δύο πράγματα αποδεικνύονται
   * εδώ και πουθενά αλλού: ότι μια λίστα **αντικειμένων** επιβιώνει ακέραιη
   * της διαδρομής API → Mongo (`Mixed`) → API, και ότι το ιστορικό γράφει
   * `from`/`to` ως πραγματικά arrays, όχι ως κείμενο.
   */
  describe('αντιστοίχιση τμημάτων (T37)', () => {
    /** Και τα δύο δείχνουν στο ίδιο Zoho department — επιτρεπτό, όχι λάθος. */
    const DEPARTMENTS = [
      {
        key: 'sales',
        label: 'Πωλήσεις',
        description: 'Τιμές, πακέτα και νέες παραγγελίες.',
        zohoDepartmentId: 'DEP-1',
      },
      {
        key: 'tech',
        label: 'Τεχνικό',
        description: 'Βλάβες, downtime και ό,τι απαιτεί τεχνική παρέμβαση.',
        zohoDepartmentId: 'DEP-1',
      },
    ];

    it('πριν γραφτεί τίποτα, η λίστα έρχεται από το env ως πραγματικός πίνακας', async () => {
      const body = await currentSettings();

      expect(body.resolvedFrom.zohoDeskDepartments).toBe('env');
      expect(body.values.zohoDeskDepartments).toEqual([ENV_DEPARTMENT]);
    });

    it('γραμμή που δείχνει σε ανύπαρκτο department → 422 με το key, καμία εγγραφή', async () => {
      const before = await currentSettings();

      const response = await put({
        values: {
          zohoDeskDepartments: [
            ...DEPARTMENTS,
            {
              key: 'billing',
              label: 'Λογιστήριο',
              description: 'Τιμολόγια και πληρωμές.',
              zohoDepartmentId: 'DEP-404',
            },
          ],
        },
        expectedVersion: before.version,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems?.[0]).toMatchObject({
        code: 'DEPARTMENT_NOT_IN_ORG',
        setting: 'zohoDeskDepartments',
      });
      expect(body.problems?.[0].detail).toContain('billing');

      const after = await currentSettings();
      expect(after.version).toBe(before.version);
      expect(after.resolvedFrom.zohoDeskDepartments).toBe('env');
    });

    it('PUT γράφει τη λίστα, το GET την επιστρέφει αυτούσια', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { zohoDeskDepartments: DEPARTMENTS },
        expectedVersion: before.version,
      }).expect(200);
      const saved = response.body as SettingsViewBody;

      expect(saved.version).toBe(before.version + 1);
      expect(saved.values.zohoDeskDepartments).toEqual(DEPARTMENTS);

      const reread = await currentSettings();
      expect(reread.values.zohoDeskDepartments).toEqual(DEPARTMENTS);
      expect(reread.resolvedFrom.zohoDeskDepartments).toBe('db');
    });

    it('το ιστορικό γράφει τη μεταβολή με from/to ως πραγματικά arrays', async () => {
      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const change = history.entries
        .flatMap((entry) => entry.changes)
        .find((entry) => entry.key === 'zohoDeskDepartments');

      expect(Array.isArray(change?.from)).toBe(true);
      expect(Array.isArray(change?.to)).toBe(true);
      expect(change).toEqual({
        key: 'zohoDeskDepartments',
        from: [ENV_DEPARTMENT],
        to: DEPARTMENTS,
        fromSource: 'env',
      });
    });

    /**
     * Το `hasOwn` μοτίβο του T34: ρητή κενή λίστα σημαίνει «κανένα τμήμα» και
     * γράφεται ως τέτοια. Ένας έλεγχος αληθοφάνειας θα την έριχνε σιωπηλά πίσω
     * στο env — δηλαδή θα αγνοούσε ακριβώς την επιλογή που μόλις έγινε.
     */
    it('ρητή κενή λίστα γράφεται και δεν πέφτει πίσω στο env', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { zohoDeskDepartments: [] },
        expectedVersion: before.version,
      }).expect(200);
      const saved = response.body as SettingsViewBody;

      expect(saved.values.zohoDeskDepartments).toEqual([]);
      expect(saved.resolvedFrom.zohoDeskDepartments).toBe('db');

      const reread = await currentSettings();
      expect(reread.values.zohoDeskDepartments).toEqual([]);
      expect(reread.resolvedFrom.zohoDeskDepartments).toBe('db');
    });
  });

  /**
   * D31 (αναθεώρηση του D13): η δυναμική λίστα προτεραιοτήτων — το σχήμα και
   * οι ρυθμίσεις του T75, μαζί με το ζωντανό validation «ανήκει στο picklist
   * του Desk» του T76 (`PRIORITY_NOT_IN_ORG`), πάνω σε αληθινή Mongo.
   */
  describe('αντιστοίχιση προτεραιοτήτων (T75/D31)', () => {
    const PRIORITIES = [
      {
        key: 'urgent',
        label: 'Επείγον',
        description: 'Πλήρης διακοπή υπηρεσίας ή απώλεια δεδομένων.',
        zohoPriority: 'High',
      },
      {
        key: 'routine',
        label: 'Συνήθης',
        description: 'Ερωτήσεις χωρίς επείγοντα χαρακτήρα.',
        zohoPriority: 'Normal',
      },
    ];

    it('πριν γραφτεί τίποτα, η λίστα είναι κενή — «όπως πριν» (D13)', async () => {
      const body = await currentSettings();

      expect(body.values.zohoDeskPriorities).toEqual([]);
    });

    it('PUT γράφει τη λίστα, το GET την επιστρέφει αυτούσια', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { zohoDeskPriorities: PRIORITIES },
        expectedVersion: before.version,
      }).expect(200);
      const saved = response.body as SettingsViewBody;

      expect(saved.version).toBe(before.version + 1);
      expect(saved.values.zohoDeskPriorities).toEqual(PRIORITIES);

      const reread = await currentSettings();
      expect(reread.values.zohoDeskPriorities).toEqual(PRIORITIES);
      expect(reread.resolvedFrom.zohoDeskPriorities).toBe('db');
    });

    it('το ιστορικό γράφει τη μεταβολή με from/to ως πραγματικά arrays', async () => {
      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const change = history.entries
        .flatMap((entry) => entry.changes)
        .find((entry) => entry.key === 'zohoDeskPriorities');

      expect(Array.isArray(change?.from)).toBe(true);
      expect(Array.isArray(change?.to)).toBe(true);
      expect(change).toEqual({
        key: 'zohoDeskPriorities',
        from: [],
        to: PRIORITIES,
        fromSource: 'default',
      });
    });

    /** Το `hasOwn` μοτίβο του T34, ίδιο με τα τμήματα (T37). */
    it('ρητή κενή λίστα γράφεται και δεν πέφτει πίσω στο default', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { zohoDeskPriorities: [] },
        expectedVersion: before.version,
      }).expect(200);
      const saved = response.body as SettingsViewBody;

      expect(saved.values.zohoDeskPriorities).toEqual([]);
      expect(saved.resolvedFrom.zohoDeskPriorities).toBe('db');

      const reread = await currentSettings();
      expect(reread.values.zohoDeskPriorities).toEqual([]);
      expect(reread.resolvedFrom.zohoDeskPriorities).toBe('db');
    });

    /**
     * T76: το βέβαιο «όχι» μπλοκάρει (D19). Λάθος `zohoPriority` δεν χαλάει
     * σήμανση — απορρίπτει **κάθε** `createTicket`, οπότε δεν φτάνει ποτέ στη
     * βάση: εδώ αποδεικνύεται με αληθινή ανάγνωση μετά το 422.
     */
    it('τιμή εκτός του picklist του org → 422 PRIORITY_NOT_IN_ORG, τίποτα δεν γράφεται', async () => {
      const before = await currentSettings();

      const response = await put({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: 'Πλήρης διακοπή υπηρεσίας.',
              zohoPriority: 'Urgent',
            },
          ],
        },
        expectedVersion: before.version,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(listTicketPriorities).toHaveBeenCalledWith('ORG-1');
      expect(body.problems?.[0]).toMatchObject({
        code: 'PRIORITY_NOT_IN_ORG',
        setting: 'zohoDeskPriorities',
      });
      expect(body.problems?.[0].detail).toContain('urgent');
      expect(body.problems?.[0].detail).toContain('High, Medium, Normal');

      const after = await currentSettings();
      expect(after.version).toBe(before.version);
      expect(after.values.zohoDeskPriorities).toEqual([]);
    });

    /** D19 χωρίς έκπτωση: «δεν ξέρω» δεν είναι «όχι». */
    it('απροσπέλαστο Desk δεν εμποδίζει την αποθήκευση της λίστας', async () => {
      listTicketPriorities.mockRejectedValueOnce(new Error('timeout'));
      const before = await currentSettings();

      const response = await put({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: 'Πλήρης διακοπή υπηρεσίας.',
              zohoPriority: 'Urgent',
            },
          ],
        },
        expectedVersion: before.version,
      }).expect(200);

      expect((response.body as SettingsViewBody).version).toBe(
        before.version + 1,
      );
    });
  });

  /**
   * D24: η έκβαση μπορεί να δηλωθεί με **ετικέτα** αντί για μετακίνηση. Εδώ
   * αποδεικνύεται ολόκληρη η αλυσίδα πάνω σε αληθινή Mongo: το «λείπει
   * προορισμός» μπλοκάρει πριν γραφτεί τίποτα, και μια πλήρης ρύθμιση σε
   * `label` αφήνει το gate ανοιχτό **χωρίς** φάκελο-προορισμό — ακριβώς αυτό
   * που το `required: true` δεν επέτρεπε να εκφραστεί.
   */
  describe('έκβαση με ετικέτα (D24)', () => {
    it('label χωρίς ετικέτα → 422 DISPOSITION_TARGET_MISSING, καμία εγγραφή', async () => {
      const before = await currentSettings();

      const response = await put({
        values: { zohoMailReviewDisposition: 'label' },
        expectedVersion: before.version,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems?.[0]).toMatchObject({
        code: 'DISPOSITION_TARGET_MISSING',
        setting: 'zohoMailReviewLabelId',
      });

      const after = await currentSettings();
      expect(after.version).toBe(before.version);
      expect(after.values.zohoMailReviewDisposition).toBe('move');
    });

    it('disposition, ετικέτα και σβήσιμο του φακέλου μαζί → 200 και ready', async () => {
      const before = await currentSettings();

      const response = await put({
        values: {
          zohoMailReviewDisposition: 'label',
          zohoMailReviewLabelId: 'LBL-review',
          // Ο φάκελος παύει να χρειάζεται — και η απουσία του δεν κλείνει
          // πια το gate.
          zohoMailReviewFolderId: '',
        },
        expectedVersion: before.version,
      }).expect(200);
      const saved = response.body as SettingsViewBody;

      expect(saved.version).toBe(before.version + 1);
      expect(saved.ready).toBe(true);
      expect(saved.problems).toEqual([]);
    });

    it('το GET επιστρέφει την έκβαση και την ετικέτα', async () => {
      const body = await currentSettings();

      expect(body.values.zohoMailReviewDisposition).toBe('label');
      expect(body.values.zohoMailReviewLabelId).toBe('LBL-review');
      expect(body.resolvedFrom.zohoMailReviewDisposition).toBe('db');
      expect(body.ready).toBe(true);
    });

    it('ο φάκελος που δεν χρησιμοποιείται δεν στέλνεται πια για έλεγχο', () => {
      const [passed] = verifyFolders.mock.calls.at(-1) as [
        Record<string, unknown>,
      ];

      expect(passed).not.toHaveProperty('zohoMailReviewFolderId');
      expect(passed).toMatchObject({ zohoMailInboxFolderId: 'F-inbox' });
    });

    it('το ιστορικό γράφει τη μεταβολή της έκβασης', async () => {
      const history = (await get('/admin/settings/history').expect(200))
        .body as HistoryBody;
      const change = history.entries
        .flatMap((entry) => entry.changes)
        .find((entry) => entry.key === 'zohoMailReviewDisposition');

      expect(change).toEqual({
        key: 'zohoMailReviewDisposition',
        from: 'move',
        to: 'label',
        fromSource: 'default',
      });
    });
  });

  describe('discovery', () => {
    it('mail/accounts, mail/folders, desk/*, llm/models απαντούν λίστες', async () => {
      const accounts = await get('/admin/discovery/mail/accounts').expect(200);
      const folders = await get('/admin/discovery/mail/folders').expect(200);
      const organizations = await get(
        '/admin/discovery/desk/organizations',
      ).expect(200);
      const departments = await get(
        '/admin/discovery/desk/departments?orgId=ORG-1',
      ).expect(200);
      const priorities = await get(
        '/admin/discovery/desk/priorities?orgId=ORG-1',
      ).expect(200);
      const models = await get('/admin/discovery/llm/models').expect(200);

      expect(accounts.body).toEqual([
        { id: 'ACC-1', name: 'thomaspb', primaryEmail: 'thomas@pointer.gr' },
      ]);
      expect(folders.body).toEqual([
        { id: 'F-inbox', path: '/Inbox', name: 'Inbox' },
      ]);
      // Το `listDepartments` mock πετυχαίνει για κάθε orgId — accessible: true.
      expect(organizations.body).toEqual([
        { id: 'ORG-1', name: 'Pointer', accessible: true },
      ]);
      expect(departments.body).toEqual([
        { id: 'DEP-1', name: 'Support', isDefault: true },
      ]);
      // D31/T76: το picklist `priority` του org, ως επιλογές για τη φόρμα.
      expect(priorities.body).toEqual([
        { value: 'High' },
        { value: 'Medium' },
        { value: 'Normal' },
      ]);
      // Και τα δύο μοντέλα, με σημαία — κανένα δεν φιλτράρεται. Το κόστος
      // φτάνει στο UI ανά εκατομμύριο tokens, ή `null` όταν δεν το ξέρουμε.
      expect(models.body).toEqual([
        {
          id: 'vendor/model-x',
          name: 'Vendor: Model X',
          supportsStructuredOutputs: true,
          pricing: { promptPerMillionUsd: 3, completionPerMillionUsd: 15 },
        },
        {
          id: 'vendor/legacy',
          name: 'Vendor: Legacy',
          supportsStructuredOutputs: false,
          pricing: null,
        },
      ]);
    });

    it('αποτυχία του Zoho → 502, ποτέ κενή λίστα', async () => {
      listFolders.mockRejectedValueOnce(new Error('boom'));

      const response = await get(
        '/admin/discovery/mail/folders?accountId=ACC-Δ',
      ).expect(502);

      expect((response.body as ErrorBody).message).toMatch(/Zoho Mail/);
      expect(response.body).not.toEqual([]);
    });
  });

  /**
   * Το ρητό acceptance του D17: τα bootstrap secrets δεν είναι στη βάση και
   * **δεν** εκτίθενται από κανένα endpoint — ούτε masked, ούτε μέσω του
   * `resolvedFrom`, ούτε μέσω μηνύματος σφάλματος, ούτε μέσω του ιστορικού.
   */
  describe('κανένα secret δεν διαρρέει', () => {
    it('καμία απάντηση δεν περιέχει bearer token ή κλειδί API', async () => {
      // Σειριακά, όχι με `Promise.all`: ο ίδιος supertest server με πολλές
      // ταυτόχρονες συνδέσεις δίνει σποραδικά ECONNRESET — θόρυβος που δεν
      // έχει σχέση με αυτό που ελέγχεται εδώ.
      const bodies: string[] = [];
      for (const path of [
        '/admin/settings',
        '/admin/settings/schema',
        '/admin/settings/history',
        '/admin/discovery/mail/accounts',
        '/admin/discovery/llm/models',
      ]) {
        bodies.push(JSON.stringify((await get(path)).body));
      }

      const failed = await put({
        values: { ZOHO_CLIENT_SECRET: 'x' },
        expectedVersion: 2,
      }).expect(400);
      bodies.push(JSON.stringify(failed.body));

      for (const body of bodies) {
        expect(body).not.toContain(ADMIN_TOKEN);
        expect(body).not.toContain(BOOTSTRAP_SECRET);
        expect(body).not.toContain('sk-or-v1');
      }
    });

    it('το schema της φόρμας δηλώνει μόνο λειτουργικές ρυθμίσεις', async () => {
      const response = await get('/admin/settings/schema').expect(200);
      const body = response.body as { fields: { env: string }[] };
      const envNames = body.fields.map((field) => field.env);

      for (const secret of [
        'ZOHO_CLIENT_SECRET',
        'ZOHO_CLIENT_ID',
        'ZOHO_MAIL_REFRESH_TOKEN',
        'ZOHO_DESK_REFRESH_TOKEN',
        'OPENROUTER_API_KEY',
        'ADMIN_BEARER_TOKEN',
        'TOKEN_ENCRYPTION_KEY',
        'MONGO_URI',
      ]) {
        expect(envNames).not.toContain(secret);
      }
    });
  });
});
