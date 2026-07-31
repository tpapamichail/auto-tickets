import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { AppConfigService } from '../config/app-config.service';
import { ReadinessService } from '../config/readiness.service';
import type { ReadinessResult } from '../config/readiness.service';
import { SETTINGS_FORM_SCHEMA, SETTING_KEYS } from '../config/settings.schema';
import type { Settings } from '../config/settings.schema';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { SettingsVersionConflictError } from '../common/errors/domain-errors';
import { SettingsRepository } from '../persistence/repositories/settings.repository';
import { ZohoDeskClient } from '../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import { BearerGuard } from './bearer.guard';
import { SettingsController } from './settings.controller';

const ADMIN_TOKEN = 'super-secret-admin-token-1234';

/** Ένα πλήρως ρυθμισμένο σύστημα — τα tests αλλάζουν μόνο ό,τι τα αφορά. */
const CONFIGURED: Record<string, unknown> = {
  zohoMailAccountId: 'ACC-1',
  zohoMailInboxFolderId: 'F-inbox',
  zohoMailReviewFolderId: 'F-review',
  zohoMailTicketedFolderId: 'F-ticketed',
  zohoMailSkippedFolderId: 'F-skipped',
  zohoVerifyFoldersOnBoot: true,
  zohoDeskOrgId: 'ORG-1',
  zohoDeskDefaultDepartmentId: 'DEP-1',
  openRouterModel: 'vendor/model-x',
  openRouterAppTitle: 'zoho-triage',
  openRouterVerifyModelOnBoot: true,
  openRouterEnablePromptCache: false,
  llmSupportConfidenceThreshold: 0.75,
  llmNotSupportConfidenceThreshold: 0.85,
  llmCircuitBreakerFailures: 5,
  llmCircuitBreakerCooldownMs: 600_000,
  pollerEnabled: true,
  pollIntervalSeconds: 90,
  pollPageSize: 50,
  pollMaxPages: 20,
  pollOverlapMinutes: 10,
  claimReaperStaleMinutes: 15,
  claimReaperMaxAttempts: 5,
  shadowMode: true,
  maxContentChars: 6_000,
  blockedDomains: [],
  dropSenders: [],
  metricsRequireAuth: true,
};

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
}

interface HistoryBody {
  entries: {
    version: number;
    changes: { key: string; from: unknown; to: unknown; fromSource?: string }[];
    changedAt: string;
    changedBy: string;
  }[];
}

function snapshotOf(
  values: Record<string, unknown>,
  version: number,
): SettingsSnapshot {
  const resolvedFrom = Object.fromEntries(
    SETTING_KEYS.map((key) => [
      key,
      Object.hasOwn(values, key) ? 'db' : 'default',
    ]),
  );

  return { ...values, version, resolvedFrom } as unknown as SettingsSnapshot;
}

describe('SettingsController', () => {
  let app: INestApplication<App>;

  /** Οι «αποθηκευμένες» τιμές — το stub του service παίζει τη βάση. */
  let stored: Record<string, unknown>;
  let version: number;

  let update: jest.Mock;
  let history: jest.Mock;
  let check: jest.Mock;
  let invalidate: jest.Mock;
  let verifyFolders: jest.Mock;
  let verifyModel: jest.Mock;
  let listDepartments: jest.Mock;
  let listTicketPriorities: jest.Mock;
  let readiness: ReadinessResult;

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const put = (body: unknown) =>
    request(app.getHttpServer())
      .put('/admin/settings')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send(body as object);

  beforeEach(async () => {
    stored = { ...CONFIGURED };
    version = 3;
    readiness = { ready: true, problems: [] };

    update = jest.fn(
      (values: Partial<Settings>, opts: { expectedVersion: number }) => {
        if (opts.expectedVersion !== version) {
          return Promise.reject(
            new SettingsVersionConflictError(opts.expectedVersion, version),
          );
        }
        stored = { ...stored, ...values };
        version += 1;
        return Promise.resolve(snapshotOf(stored, version));
      },
    );
    history = jest.fn().mockResolvedValue([]);
    check = jest.fn(() => Promise.resolve(readiness));
    invalidate = jest.fn();
    verifyFolders = jest.fn().mockResolvedValue({ ok: true });
    verifyModel = jest.fn().mockResolvedValue({ supported: true });
    listDepartments = jest.fn().mockResolvedValue([
      { id: 'DEP-1', name: 'Support', isDefault: true },
      { id: 'DEP-2', name: 'Sales', isDefault: false },
    ]);
    // Το picklist του demo org, όπως το είδε ζωντανά το T76 (D31).
    listTicketPriorities = jest
      .fn()
      .mockResolvedValue(['High', 'Medium', 'Normal']);

    const moduleRef = await Test.createTestingModule({
      controllers: [SettingsController],
      providers: [
        BearerGuard,
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: ADMIN_TOKEN },
        },
        {
          provide: SettingsService,
          useValue: {
            snapshot: () => Promise.resolve(snapshotOf(stored, version)),
            update,
          },
        },
        { provide: ReadinessService, useValue: { check, invalidate } },
        { provide: SettingsRepository, useValue: { history } },
        { provide: ZohoMailClient, useValue: { verifyFolders } },
        {
          provide: ZohoDeskClient,
          useValue: { listDepartments, listTicketPriorities },
        },
        {
          provide: OpenRouterClient,
          useValue: { verifyModelSupportsStructuredOutputs: verifyModel },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('αυθεντικοποίηση', () => {
    it.each([
      ['get', '/admin/settings'],
      ['get', '/admin/settings/schema'],
      ['get', '/admin/settings/history'],
      ['put', '/admin/settings'],
    ])('χωρίς bearer → 401 (%s %s)', async (method, path) => {
      const call =
        method === 'get'
          ? request(app.getHttpServer()).get(path)
          : request(app.getHttpServer()).put(path).send({});

      await call.expect(401);
    });
  });

  describe('GET /admin/settings', () => {
    it('επιστρέφει τιμές, version, προέλευση και κατάσταση readiness μαζί', async () => {
      readiness = {
        ready: false,
        problems: [
          {
            code: 'MISSING_SETTING',
            setting: 'zohoDeskOrgId',
            detail: 'λείπει',
          },
        ],
      };

      const response = await get('/admin/settings').expect(200);
      const body = response.body as SettingsViewBody;

      expect(body.version).toBe(3);
      expect(body.values.openRouterModel).toBe('vendor/model-x');
      expect(body.resolvedFrom.openRouterModel).toBe('db');
      expect(body.ready).toBe(false);
      expect(body.problems[0].code).toBe('MISSING_SETTING');
    });

    it('εκθέτει μόνο λειτουργικές ρυθμίσεις — κανένα bootstrap secret (D17)', async () => {
      const response = await get('/admin/settings').expect(200);
      const body = response.body as SettingsViewBody;

      // Υποσύνολο και όχι ισότητα: μια προαιρετική ρύθμιση χωρίς τιμή
      // (`openRouterAppUrl`) δεν έχει τι να επιστρέψει, και το JSON δεν
      // μπορεί να μεταφέρει `undefined`. Το κρίσιμο είναι ότι **τίποτα** έξω
      // από τις λειτουργικές ρυθμίσεις δεν εμφανίζεται.
      for (const key of Object.keys(body.values)) {
        expect(SETTING_KEYS).toContain(key);
      }
      expect(Object.keys(body.values)).toContain('openRouterModel');
      expect(JSON.stringify(body)).not.toContain(ADMIN_TOKEN);
    });

    /**
     * Ό,τι βρεθεί στη βάση εκτός των γνωστών ρυθμίσεων δεν φεύγει προς τα έξω:
     * η λίστα των πεδίων είναι whitelist, όχι ό,τι έτυχε να αποθηκευτεί.
     */
    it('δεν διαρρέει άγνωστα κλειδιά που τυχόν υπάρχουν στη βάση', async () => {
      stored = { ...CONFIGURED, ZOHO_CLIENT_SECRET: 'διαρροή' };

      const response = await get('/admin/settings').expect(200);

      expect(JSON.stringify(response.body)).not.toContain('διαρροή');
    });
  });

  describe('GET /admin/settings/schema', () => {
    it('επιστρέφει το schema της φόρμας, χωρίς zod objects', async () => {
      const response = await get('/admin/settings/schema').expect(200);

      expect(response.body).toEqual(
        JSON.parse(JSON.stringify(SETTINGS_FORM_SCHEMA)),
      );
    });
  });

  describe('GET /admin/settings/history', () => {
    it('επιστρέφει τις τελευταίες αλλαγές', async () => {
      const changedAt = new Date('2026-07-28T10:00:00.000Z');
      history.mockResolvedValue([
        {
          version: 3,
          changes: [
            { key: 'shadowMode', from: true, to: false, fromSource: 'db' },
          ],
          changedAt,
          changedBy: 'admin-api',
        },
      ]);

      const response = await get('/admin/settings/history').expect(200);
      const body = response.body as HistoryBody;

      expect(body.entries).toHaveLength(1);
      // Το `fromSource` περνά αυτούσιο (T35) — ο controller δεν το υπολογίζει,
      // απλώς δεν το φιλτράρει έξω μαζί με τα άλλα γνωστά κλειδιά.
      expect(body.entries[0].changes[0]).toEqual({
        key: 'shadowMode',
        from: true,
        to: false,
        fromSource: 'db',
      });
      expect(body.entries[0].changedBy).toBe('admin-api');
    });

    it('τιμά το ?limit=', async () => {
      await get('/admin/settings/history?limit=5').expect(200);

      expect(history).toHaveBeenCalledWith(5);
    });

    it('άκυρο limit → 400', async () => {
      await get('/admin/settings/history?limit=-3').expect(400);
      await get('/admin/settings/history?limit=χίλια').expect(400);
    });

    /**
     * Το ιστορικό γράφεται από αυτό το API και δεν περιέχει secrets — αλλά η
     * απάντηση δεν στηρίζεται σε αυτό: ό,τι δεν είναι γνωστή ρύθμιση κόβεται.
     */
    it('δεν εκθέτει αλλαγές σε κλειδιά που δεν είναι ρυθμίσεις', async () => {
      history.mockResolvedValue([
        {
          version: 2,
          changes: [
            { key: 'shadowMode', from: true, to: false },
            { key: 'ZOHO_CLIENT_SECRET', from: 'παλιό', to: 'νέο' },
          ],
          changedAt: new Date(),
          changedBy: 'admin-api',
        },
      ]);

      const response = await get('/admin/settings/history').expect(200);
      const body = response.body as HistoryBody;

      expect(body.entries[0].changes).toEqual([
        { key: 'shadowMode', from: true, to: false },
      ]);
      expect(JSON.stringify(body)).not.toContain('ZOHO_CLIENT_SECRET');
    });
  });

  describe('PUT /admin/settings — βήμα 1: zod', () => {
    it('άκυρος τύπος → 400 με το όνομα του πεδίου', async () => {
      const response = await put({
        values: { pollPageSize: 'πολλά' },
        expectedVersion: 3,
      }).expect(400);
      const body = response.body as ErrorBody;

      expect(body.errors).toHaveLength(1);
      expect(body.errors?.[0].setting).toBe('pollPageSize');
      expect(body.errors?.[0].message).toContain('αριθμ');
      expect(update).not.toHaveBeenCalled();
    });

    it('τιμή εκτός ορίων → 400', async () => {
      const response = await put({
        values: { llmSupportConfidenceThreshold: 1.5 },
        expectedVersion: 3,
      }).expect(400);

      expect((response.body as ErrorBody).errors?.[0].setting).toBe(
        'llmSupportConfidenceThreshold',
      );
    });

    it('άγνωστο κλειδί → 400 αντί για σιωπηλή αγνόηση', async () => {
      const response = await put({
        values: { ZOHO_CLIENT_SECRET: 'x' },
        expectedVersion: 3,
      }).expect(400);

      expect((response.body as ErrorBody).errors?.[0].setting).toBe(
        'ZOHO_CLIENT_SECRET',
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('χωρίς expectedVersion → 400', async () => {
      const response = await put({ values: { shadowMode: false } }).expect(400);

      expect((response.body as ErrorBody).errors?.[0].setting).toBe(
        'expectedVersion',
      );
    });

    it('χωρίς values → 400', async () => {
      await put({ expectedVersion: 3 }).expect(400);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('PUT /admin/settings — βήμα 2: σημασιολογικοί έλεγχοι', () => {
    it('ανύπαρκτο folder id → 422 FOLDER_NOT_FOUND, καμία εγγραφή', async () => {
      verifyFolders.mockResolvedValue({
        ok: false,
        reason: 'missing',
        missing: ['zohoMailReviewFolderId'],
        detail: 'Ο φάκελος 12345 δεν υπάρχει στον λογαριασμό.',
      });

      const response = await put({
        values: { zohoMailReviewFolderId: '12345' },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems).toHaveLength(1);
      expect(body.problems?.[0].code).toBe('FOLDER_NOT_FOUND');
      expect(body.problems?.[0].setting).toBe('zohoMailReviewFolderId');
      expect(body.problems?.[0].detail).toContain('12345');
      expect(update).not.toHaveBeenCalled();
    });

    it('ελέγχει τους υποψήφιους φακέλους στον υποψήφιο λογαριασμό', async () => {
      await put({
        values: { zohoMailAccountId: 'ACC-2', zohoMailReviewFolderId: 'F-9' },
        expectedVersion: 3,
      }).expect(200);

      expect(verifyFolders).toHaveBeenCalledWith(
        expect.objectContaining({
          zohoMailAccountId: 'ACC-2',
          zohoMailReviewFolderId: 'F-9',
          // Οι υπόλοιποι φάκελοι έρχονται από τις τρέχουσες τιμές.
          zohoMailInboxFolderId: 'F-inbox',
        }),
      );
    });

    it('μοντέλο χωρίς structured outputs → 422 MODEL_UNSUPPORTED', async () => {
      verifyModel.mockResolvedValue({
        supported: false,
        reason: 'unsupported',
        detail: 'Το μοντέλο "vendor/weak" δεν υποστηρίζει structured_outputs.',
      });

      const response = await put({
        values: { openRouterModel: 'vendor/weak' },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(verifyModel).toHaveBeenCalledWith('vendor/weak');
      expect(body.problems?.[0]).toMatchObject({
        code: 'MODEL_UNSUPPORTED',
        setting: 'openRouterModel',
      });
      expect(update).not.toHaveBeenCalled();
    });

    it('μοντέλο που δεν υπάρχει στη λίστα → 422 MODEL_UNSUPPORTED', async () => {
      verifyModel.mockResolvedValue({
        supported: false,
        reason: 'unknown-model',
        detail: 'Το μοντέλο "vendor/ghost" δεν βρέθηκε.',
      });

      await put({
        values: { openRouterModel: 'vendor/ghost' },
        expectedVersion: 3,
      }).expect(422);
    });

    /**
     * Η καρδιά του βήματος 2: το department επικυρώνεται ως προς το **νέο**
     * org. Με έλεγχο πάνω στις αποθηκευμένες τιμές θα περνούσε ρύθμιση που
     * σκάει στο πρώτο ticket.
     */
    it('PUT που αλλάζει org και department ελέγχει το department στο νέο org', async () => {
      listDepartments.mockResolvedValue([
        { id: 'DEP-9', name: 'Support', isDefault: true },
      ]);

      const response = await put({
        values: {
          zohoDeskOrgId: 'ORG-2',
          zohoDeskDefaultDepartmentId: 'DEP-9',
        },
        expectedVersion: 3,
      }).expect(200);

      expect(listDepartments).toHaveBeenCalledWith('ORG-2');
      expect((response.body as SettingsViewBody).values.zohoDeskOrgId).toBe(
        'ORG-2',
      );
    });

    it('department που δεν ανήκει στο νέο org → 422 DEPARTMENT_NOT_IN_ORG', async () => {
      listDepartments.mockResolvedValue([
        { id: 'DEP-9', name: 'Support', isDefault: true },
      ]);

      const response = await put({
        values: { zohoDeskOrgId: 'ORG-2' },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(listDepartments).toHaveBeenCalledWith('ORG-2');
      expect(body.problems?.[0]).toMatchObject({
        code: 'DEPARTMENT_NOT_IN_ORG',
        setting: 'zohoDeskDefaultDepartmentId',
      });
      expect(update).not.toHaveBeenCalled();
    });

    /**
     * T37: η λίστα τμημάτων επικυρώνεται **γραμμή προς γραμμή**, με την ίδια
     * μία κλήση `listDepartments`. Το μήνυμα λέει ποιο `key` φταίει: ένα
     * σκέτο «department not in org» πάνω σε λίστα 8 γραμμών δεν βοηθά κανέναν.
     */
    it('έγκυρη λίστα τμημάτων περνά με μία μόνο κλήση listDepartments', async () => {
      await put({
        values: {
          zohoDeskDepartments: [
            {
              key: 'sales',
              label: 'Πωλήσεις',
              description: 'Τιμές και νέες παραγγελίες.',
              zohoDepartmentId: 'DEP-2',
            },
            {
              key: 'tech',
              label: 'Τεχνικό',
              description: 'Βλάβες και downtime.',
              zohoDepartmentId: 'DEP-1',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(200);

      expect(listDepartments).toHaveBeenCalledTimes(1);
      expect(listDepartments).toHaveBeenCalledWith('ORG-1');
    });

    it('τμήμα της λίστας σε ανύπαρκτο department → 422 με το key στο μήνυμα', async () => {
      const response = await put({
        values: {
          zohoDeskDepartments: [
            {
              key: 'tech',
              label: 'Τεχνικό',
              description: 'Βλάβες και downtime.',
              zohoDepartmentId: 'DEP-404',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems).toHaveLength(1);
      expect(body.problems?.[0]).toMatchObject({
        code: 'DEPARTMENT_NOT_IN_ORG',
        setting: 'zohoDeskDepartments',
      });
      expect(body.problems?.[0].detail).toContain('tech');
      expect(body.problems?.[0].detail).toContain('DEP-404');
      expect(update).not.toHaveBeenCalled();
    });

    it('δύο άκυρα τμήματα αναφέρονται και τα δύο, με μία κλήση', async () => {
      const response = await put({
        values: {
          zohoDeskDepartments: [
            {
              key: 'sales',
              label: 'Πωλήσεις',
              description: 'Τιμές και νέες παραγγελίες.',
              zohoDepartmentId: 'DEP-2',
            },
            {
              key: 'tech',
              label: 'Τεχνικό',
              description: 'Βλάβες και downtime.',
              zohoDepartmentId: 'DEP-404',
            },
            {
              key: 'billing',
              label: 'Λογιστήριο',
              description: 'Τιμολόγια και πληρωμές.',
              zohoDepartmentId: 'DEP-405',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      const details = (body.problems ?? []).map((problem) => problem.detail);
      expect(details).toHaveLength(2);
      expect(details.join(' ')).toContain('tech');
      expect(details.join(' ')).toContain('billing');
      expect(details.join(' ')).not.toContain('sales');
      expect(listDepartments).toHaveBeenCalledTimes(1);
      expect(update).not.toHaveBeenCalled();
    });

    /**
     * D31/T76: το `zohoPriority` κάθε γραμμής είναι ελεύθερο κείμενο, και ένα
     * τυπογραφικό εκεί δεν χαλάει σήμανση — **απορρίπτει κάθε `createTicket`**
     * μέχρι να το προσέξει άνθρωπος. Γι' αυτό, σε αντίθεση με τους στόχους των
     * κανόνων του D28, το picklist ρωτιέται ζωντανά τη στιγμή του PUT.
     */
    it('έγκυρη λίστα προτεραιοτήτων περνά με μία μόνο κλήση listTicketPriorities', async () => {
      await put({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: 'Πλήρης διακοπή υπηρεσίας.',
              zohoPriority: 'High',
            },
            {
              key: 'routine',
              label: 'Συνήθης',
              description: 'Ερωτήσεις χωρίς επείγοντα χαρακτήρα.',
              zohoPriority: 'Normal',
            },
            {
              key: 'medium',
              label: 'Μεσαία',
              description: 'Ενοχλητικό αλλά όχι μπλοκαριστικό.',
              zohoPriority: 'Medium',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(200);

      expect(listTicketPriorities).toHaveBeenCalledTimes(1);
      expect(listTicketPriorities).toHaveBeenCalledWith('ORG-1');
    });

    it('προτεραιότητα εκτός picklist → 422 PRIORITY_NOT_IN_ORG με το key και τις επιτρεπτές τιμές', async () => {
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
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems).toHaveLength(1);
      expect(body.problems?.[0]).toMatchObject({
        code: 'PRIORITY_NOT_IN_ORG',
        setting: 'zohoDeskPriorities',
      });
      expect(body.problems?.[0].detail).toContain('urgent');
      expect(body.problems?.[0].detail).toContain('Urgent');
      // Οι τιμές που δέχεται το org: χωρίς αυτές ο χειριστής μαντεύει.
      expect(body.problems?.[0].detail).toContain('High');
      expect(body.problems?.[0].detail).toContain('Normal');
      expect(update).not.toHaveBeenCalled();
    });

    it('δύο άκυρες προτεραιότητες αναφέρονται και οι δύο, με μία κλήση', async () => {
      const response = await put({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: 'Πλήρης διακοπή υπηρεσίας.',
              zohoPriority: 'Urgent',
            },
            {
              key: 'routine',
              label: 'Συνήθης',
              description: 'Ερωτήσεις χωρίς επείγοντα χαρακτήρα.',
              zohoPriority: 'Normal',
            },
            {
              key: 'low',
              label: 'Χαμηλή',
              description: 'Μπορεί να περιμένει.',
              zohoPriority: 'Low',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      const details = (body.problems ?? []).map((problem) => problem.detail);
      expect(details).toHaveLength(2);
      expect(details.join(' ')).toContain('urgent');
      expect(details.join(' ')).toContain('low');
      expect(details.join(' ')).not.toContain('routine');
      expect(listTicketPriorities).toHaveBeenCalledTimes(1);
      expect(update).not.toHaveBeenCalled();
    });

    it('αποτυχία του Desk δεν μπλοκάρει την αποθήκευση των προτεραιοτήτων (D19)', async () => {
      listTicketPriorities.mockRejectedValue(new Error('timeout'));

      await put({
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
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    /**
     * D19 χωρίς έκπτωση: κενό picklist (πεδίο απόν στο org, scope που λείπει)
     * σημαίνει «δεν ξέρω», όχι «όλα άκυρα». Μπλοκάρει μόνο το βέβαιο όχι.
     */
    it('κενό picklist δεν μπλοκάρει την αποθήκευση', async () => {
      listTicketPriorities.mockResolvedValue([]);

      await put({
        values: {
          zohoDeskPriorities: [
            {
              key: 'urgent',
              label: 'Επείγον',
              description: 'Πλήρης διακοπή υπηρεσίας.',
              zohoPriority: 'Οτιδήποτε',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    it('κενή λίστα προτεραιοτήτων δεν προκαλεί καμία κλήση', async () => {
      await put({
        values: { zohoDeskPriorities: [] },
        expectedVersion: 3,
      }).expect(200);

      expect(listTicketPriorities).not.toHaveBeenCalled();
      expect(update).toHaveBeenCalled();
    });

    /**
     * Το υποψήφιο snapshot, όχι το αποθηκευμένο (D19): αλλαγή org επικυρώνει
     * τις **υπάρχουσες** γραμμές ως προς το **νέο** picklist.
     */
    it('αλλαγή org ελέγχει τις αποθηκευμένες προτεραιότητες στο νέο org', async () => {
      stored = {
        ...CONFIGURED,
        zohoDeskPriorities: [
          {
            key: 'urgent',
            label: 'Επείγον',
            description: 'Πλήρης διακοπή υπηρεσίας.',
            zohoPriority: 'High',
          },
        ],
      };
      listTicketPriorities.mockResolvedValue(['Low', 'Normal', 'Urgent']);

      const response = await put({
        values: {
          zohoDeskOrgId: 'ORG-2',
          zohoDeskDefaultDepartmentId: 'DEP-1',
        },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(listTicketPriorities).toHaveBeenCalledWith('ORG-2');
      expect(
        body.problems?.some(
          (problem) => problem.code === 'PRIORITY_NOT_IN_ORG',
        ),
      ).toBe(true);
      expect(update).not.toHaveBeenCalled();
    });

    it('αποτυχία του Desk δεν μπλοκάρει την αποθήκευση της λίστας (D19)', async () => {
      listDepartments.mockRejectedValue(new Error('timeout'));

      await put({
        values: {
          zohoDeskDepartments: [
            {
              key: 'tech',
              label: 'Τεχνικό',
              description: 'Βλάβες και downtime.',
              zohoDepartmentId: 'DEP-404',
            },
          ],
        },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    /**
     * D24: αλλαγή disposition **πρέπει** να ξαναελέγχει. Χωρίς αυτό, ένα PUT
     * που γυρίζει την έκβαση σε `label` χωρίς ετικέτα περνά, και το μήνυμα
     * καταλήγει χωρίς καμία σήμανση.
     */
    it('αλλαγή μόνο του disposition σε label χωρίς ετικέτα → 422, καμία εγγραφή', async () => {
      const response = await put({
        values: { zohoMailReviewDisposition: 'label' },
        expectedVersion: 3,
      }).expect(422);
      const body = response.body as ErrorBody;

      expect(body.problems).toHaveLength(1);
      expect(body.problems?.[0]).toMatchObject({
        code: 'DISPOSITION_TARGET_MISSING',
        setting: 'zohoMailReviewLabelId',
      });
      expect(update).not.toHaveBeenCalled();
    });

    it('disposition και ετικέτα στο ίδιο PUT περνούν', async () => {
      await put({
        values: {
          zohoMailReviewDisposition: 'label',
          zohoMailReviewLabelId: 'LBL-1',
        },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    it('σβήσιμο της ετικέτας ενώ η έκβαση είναι σε label → 422', async () => {
      stored = {
        ...CONFIGURED,
        zohoMailSkippedDisposition: 'both',
        zohoMailSkippedLabelId: 'LBL-2',
      };

      const response = await put({
        values: { zohoMailSkippedLabelId: '   ' },
        expectedVersion: 3,
      }).expect(422);

      expect((response.body as ErrorBody).problems?.[0]).toMatchObject({
        code: 'DISPOSITION_TARGET_MISSING',
        setting: 'zohoMailSkippedLabelId',
      });
      expect(update).not.toHaveBeenCalled();
    });

    it('ο φάκελος που δεν χρησιμοποιείται δεν στέλνεται για έλεγχο', async () => {
      stored = { ...CONFIGURED, zohoMailReviewLabelId: 'LBL-1' };

      await put({
        values: { zohoMailReviewDisposition: 'label' },
        expectedVersion: 3,
      }).expect(200);

      const [passed] = verifyFolders.mock.calls[0] as [Record<string, unknown>];
      expect(passed).not.toHaveProperty('zohoMailReviewFolderId');
      expect(passed).toMatchObject({ zohoMailInboxFolderId: 'F-inbox' });
    });

    /**
     * D19: ο έλεγχος αφορά τις εκβάσεις που **αγγίζει** το PUT. Αλλιώς ένα
     * σύστημα που ρυθμίζεται σταδιακά δεν θα μπορούσε να αποθηκεύσει τον
     * λογαριασμό όσο λείπει ένας φάκελος άλλης έκβασης.
     */
    it('έκβαση που δεν αγγίζει το PUT δεν μπλοκάρει την αποθήκευση', async () => {
      stored = { ...CONFIGURED };
      delete stored.zohoMailTicketedFolderId;

      await put({
        values: { zohoMailAccountId: 'ACC-2' },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    it('ρύθμιση άσχετη με Zoho/LLM δεν προκαλεί καμία δικτυακή κλήση', async () => {
      await put({ values: { shadowMode: false }, expectedVersion: 3 }).expect(
        200,
      );

      expect(verifyFolders).not.toHaveBeenCalled();
      expect(verifyModel).not.toHaveBeenCalled();
      expect(listDepartments).not.toHaveBeenCalled();
      expect(listTicketPriorities).not.toHaveBeenCalled();
    });

    /**
     * D18: σε αρύθμιστο σύστημα οι ρυθμίσεις συμπληρώνονται σταδιακά. Ένα PUT
     * που ορίζει τον λογαριασμό ενώ λείπουν ακόμη οι φάκελοι δεν επιτρέπεται
     * να απορριφθεί — αλλιώς δεν υπάρχει σειρά με την οποία να ρυθμιστεί ποτέ.
     */
    it('όσο λείπουν υποχρεωτικές τιμές, ο έλεγχος φακέλων δεν τρέχει', async () => {
      stored = { ...CONFIGURED };
      delete stored.zohoMailReviewFolderId;

      await put({
        values: { zohoMailAccountId: 'ACC-2' },
        expectedVersion: 3,
      }).expect(200);

      expect(verifyFolders).not.toHaveBeenCalled();
      expect(update).toHaveBeenCalled();
    });

    /**
     * Ένας έλεγχος που **δεν μπόρεσε να τρέξει** δεν είναι αποτυχημένος
     * έλεγχος. Το μπλοκάρισμα εδώ θα ξαναέφτιαχνε το αδιέξοδο του D18: με
     * λάθος accountId κάθε κλήση Mail αποτυγχάνει, άρα ο διορθωμένος
     * λογαριασμός δεν θα μπορούσε ποτέ να αποθηκευτεί. Το readiness το
     * αναφέρει ούτως ή άλλως στο `/health/ready`.
     */
    it('απροσπέλαστο Zoho δεν μπλοκάρει την αποθήκευση', async () => {
      verifyFolders.mockResolvedValue({
        ok: false,
        reason: 'unreachable',
        detail: 'το Zoho Mail δεν απάντησε',
      });

      await put({
        values: { zohoMailReviewFolderId: 'F-42' },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });

    it('αποτυχία του Desk δεν μπλοκάρει την αποθήκευση', async () => {
      listDepartments.mockRejectedValue(new Error('403'));

      await put({
        values: { zohoDeskDefaultDepartmentId: 'DEP-2' },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalled();
    });
  });

  describe('PUT /admin/settings — βήμα 3: expectedVersion', () => {
    it('ξεπερασμένο expectedVersion → 409', async () => {
      const response = await put({
        values: { shadowMode: false },
        expectedVersion: 2,
      }).expect(409);
      const body = response.body as ErrorBody & {
        expectedVersion?: number;
        currentVersion?: number;
      };

      expect(body.expectedVersion).toBe(2);
      expect(body.currentVersion).toBe(3);
    });
  });

  describe('PUT /admin/settings — επιτυχία', () => {
    it('γράφει μόνο τα πεδία που στάλθηκαν — κανένα default', async () => {
      await put({ values: { shadowMode: false }, expectedVersion: 3 }).expect(
        200,
      );

      expect(update).toHaveBeenCalledWith(
        { shadowMode: false },
        expect.objectContaining({ expectedVersion: 3 }),
      );
    });

    it('επιστρέφει το νέο snapshot με αυξημένο version', async () => {
      const response = await put({
        values: { shadowMode: false },
        expectedVersion: 3,
      }).expect(200);
      const body = response.body as SettingsViewBody;

      expect(body.version).toBe(4);
      expect(body.values.shadowMode).toBe(false);
      expect(body.ready).toBe(true);
    });

    it('κανονικοποιεί τις λίστες όπως και το .env', async () => {
      await put({
        values: { blockedDomains: [' SPAM.example ', ''] },
        expectedVersion: 3,
      }).expect(200);

      expect(update).toHaveBeenCalledWith(
        { blockedDomains: ['spam.example'] },
        expect.anything(),
      );
    });

    it('ακυρώνει το cached readiness ώστε το gate να αρθεί χωρίς αναμονή', async () => {
      await put({ values: { shadowMode: false }, expectedVersion: 3 }).expect(
        200,
      );

      expect(invalidate).toHaveBeenCalled();
    });
  });
});
