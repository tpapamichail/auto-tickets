import { INestApplication } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection } from 'mongoose';
import nock from 'nock';
import request from 'supertest';
import { App } from 'supertest/types';
import type {
  ClassificationResult,
  ReplayPreviewResponse,
  ReplayResultsView,
  ReplayRunDetailView,
  ReplayRunListView,
} from '@auto-tickets/shared';

import { BearerGuard } from '../src/admin/bearer.guard';
import { ReplayController } from '../src/admin/replay.controller';
import { OpenRouterClient } from '../src/classification/llm/openrouter.client';
import { AppConfigService } from '../src/config/app-config.service';
import { SettingsService } from '../src/config/settings.service';
import type { SettingsSnapshot } from '../src/config/settings.types';
import { PersistenceModule } from '../src/persistence/persistence.module';
import { ReplayResultRepository } from '../src/persistence/repositories/replay-result.repository';
import { ReplayRunRepository } from '../src/persistence/repositories/replay-run.repository';
import { REPLAY_QUEUE } from '../src/queue/queue.constants';
import { ReplayService } from '../src/replay/replay.service';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';
const OPENROUTER_HOST = 'https://openrouter.e2e';
const OPENROUTER_BASE_PATH = '/api/v1';
const CANDIDATE_MODEL = 'candidate/model';

/**
 * Το candidate config επιλύεται πάνω στο **τρέχον** snapshot (D19/D34): ό,τι
 * δεν στάλθηκε κρατά την τιμή της παραγωγής.
 */
const SNAPSHOT = {
  openRouterModel: 'production/model',
  openRouterTemperature: 0,
  llmSupportConfidenceThreshold: 0.75,
  llmNotSupportConfidenceThreshold: 0.85,
  llmDepartmentConfidenceThreshold: 0.7,
  llmSkippedRuleConfidenceThreshold: 0.7,
  zohoDeskDepartments: [],
  zohoMailSkippedRules: [],
  zohoDeskPriorities: [],
  version: 11,
} as unknown as SettingsSnapshot;

/** Το σώμα σφάλματος των `/admin/replay/*` — ένα σχήμα για όλα (T89). */
interface ReplayErrorBody {
  statusCode: number;
  message: string;
  errors?: { param: string; message: string }[];
  activeRunId?: string;
}

const errorBody = (response: { body: unknown }): ReplayErrorBody =>
  response.body as ReplayErrorBody;

const classification = (confidence: number): ClassificationResult => ({
  isSupportRequest: true,
  confidence,
  reasoning: 'αιτιολόγηση',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Θέμα',
  summary: 'σύνοψη',
  containsCredentials: false,
});

/**
 * **End-to-end του admin API του replay lab** (D34, T89) πάνω σε αληθινή
 * Mongo: preview → create → οι μετρητές του κύκλου → λίστα, λεπτομέρεια,
 * αποτελέσματα με φίλτρο.
 *
 * Τι είναι πραγματικό: η Mongo (`MongoMemoryServer`), τα schemas, τα
 * repositories, ο `ReplayService` του T87 και ο `OpenRouterClient` — ο
 * έλεγχος `structured_outputs` του D10 τρέχει αληθινά, με `nock` στο
 * `GET /models`.
 *
 * Τι λείπει επίτηδες: **η εκτέλεση του run**. Η ουρά είναι διπλό (`add`
 * καταγράφεται, τίποτα δεν καταναλώνεται) και ο κύκλος του πειράματος
 * προσομοιώνεται γράφοντας μετρητές και αποτελέσματα από τα repositories.
 * Έτσι κανένα token δεν φεύγει προς πάροχο και το test ελέγχει αυτό που είναι
 * δικό του: το συμβόλαιο HTTP, όχι τον executor του T88.
 */
describe('Το admin API του replay lab (e2e)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let app: INestApplication<App>;
  let runs: ReplayRunRepository;
  let results: ReplayResultRepository;
  let queue: { add: jest.Mock };

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const post = (path: string, body: unknown) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send(body as object);

  /** Το `GET /models` του OpenRouter, με το μοντέλο να δηλώνει τι θέλουμε. */
  const mockModels = (supportedParameters: string[]): void => {
    nock(OPENROUTER_HOST)
      .get(`${OPENROUTER_BASE_PATH}/models`)
      .reply(200, {
        data: [
          {
            id: CANDIDATE_MODEL,
            name: 'Candidate',
            supported_parameters: supportedParameters,
          },
        ],
      });
  };

  /** Ένα audit record με το μήνυμά του — δηλαδή ένα αναπαράξιμο μήνυμα. */
  const seedMessage = async (
    zohoMessageId: string,
    options: { sentPrompt: string; receivedTime: string },
  ): Promise<void> => {
    await connection.collection('classification_audit').insertOne({
      zohoMessageId,
      redactedInput: 'λογοκριμένο',
      sentPrompt: options.sentPrompt,
      rawResponse: '{}',
      parsedResult: classification(0.6),
      model: 'production/model',
      inputTokens: 900,
      outputTokens: 70,
      latencyMs: 500,
      promptVersion: 'v3',
      settingsVersion: 11,
      createdAt: new Date(options.receivedTime),
    });
    await connection.collection('processed_messages').insertOne({
      zohoMessageId,
      folderId: 'folder-1',
      fromAddress: `${zohoMessageId}@example.com`,
      subject: `Θέμα του ${zohoMessageId}`,
      receivedTime: new Date(options.receivedTime),
      status: 'TICKETED',
      decisionPath: 'LLM',
      attempts: 1,
      shadowMode: false,
    });
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    queue = { add: jest.fn().mockResolvedValue(undefined) };

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      controllers: [ReplayController],
      providers: [
        BearerGuard,
        ReplayService,
        OpenRouterClient,
        {
          provide: AppConfigService,
          useValue: {
            adminBearerToken: ADMIN_TOKEN,
            openRouterApiKey: 'e2e-key',
            openRouterBaseUrl: `${OPENROUTER_HOST}${OPENROUTER_BASE_PATH}`,
            openRouterTimeoutMs: 1_000,
            openRouterMaxRetries: 0,
          },
        },
        {
          provide: SettingsService,
          useValue: { snapshot: () => Promise.resolve(SNAPSHOT) },
        },
        { provide: REPLAY_QUEUE, useValue: queue },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    runs = moduleRef.get(ReplayRunRepository);
    results = moduleRef.get(ReplayResultRepository);
    await connection.syncIndexes();

    app = moduleRef.createNestApplication();
    await app.init();

    // Καμία δικτυακή κλήση δεν επιτρέπεται να ξεφύγει: ό,τι δεν είναι
    // στημένο με nock πρέπει να σκάσει, όχι να φτάσει σε πάροχο.
    nock.disableNetConnect();
    nock.enableNetConnect((host) => host.includes('127.0.0.1'));
  }, 120_000);

  afterAll(async () => {
    nock.cleanAll();
    nock.enableNetConnect();
    await app?.close();
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
  }, 60_000);

  beforeEach(async () => {
    nock.cleanAll();
    queue.add.mockClear();
    await connection.collection('classification_audit').deleteMany({});
    await connection.collection('processed_messages').deleteMany({});
    await connection.collection('replay_runs').deleteMany({});
    await connection.collection('replay_results').deleteMany({});
  });

  describe('authentication', () => {
    it('απορρίπτει χωρίς bearer token', async () => {
      await request(app.getHttpServer()).get('/admin/replay').expect(401);
      await request(app.getHttpServer())
        .post('/admin/replay/preview')
        .send({ filters: {}, overrides: {} })
        .expect(401);
    });
  });

  describe('POST /admin/replay/preview', () => {
    it('μετρά ταιριάσματα, επιλέξιμα και μη — και εκτιμά tokens', async () => {
      await seedMessage('msg-1', {
        sentPrompt: 'το κείμενο 1',
        receivedTime: '2026-01-10T10:00:00.000Z',
      });
      await seedMessage('msg-2', {
        sentPrompt: 'το κείμενο 2',
        receivedTime: '2026-01-11T10:00:00.000Z',
      });
      // Μη αναπαράξιμο (πριν το T72): **μετριέται**, ποτέ σιωπηλή παράλειψη.
      await seedMessage('msg-3', {
        sentPrompt: '',
        receivedTime: '2026-01-12T10:00:00.000Z',
      });

      const response = await post('/admin/replay/preview', {
        filters: {},
        overrides: {},
      }).expect(200);

      expect(response.body as ReplayPreviewResponse).toEqual({
        matched: 3,
        eligible: 2,
        ineligible: 1,
        tokenEstimate: { inputTokens: 1_800, outputTokens: 140 },
      });
    });

    it('σέβεται τα φίλτρα ημερομηνίας', async () => {
      await seedMessage('msg-1', {
        sentPrompt: 'παλιό',
        receivedTime: '2025-12-01T10:00:00.000Z',
      });
      await seedMessage('msg-2', {
        sentPrompt: 'πρόσφατο',
        receivedTime: '2026-01-11T10:00:00.000Z',
      });

      const response = await post('/admin/replay/preview', {
        filters: { from: '2026-01-01T00:00:00.000Z' },
        overrides: {},
      }).expect(200);

      expect((response.body as ReplayPreviewResponse).eligible).toBe(1);
    });

    it('δεν γράφει τίποτα και δεν βάζει τίποτα στην ουρά', async () => {
      await seedMessage('msg-1', {
        sentPrompt: 'κείμενο',
        receivedTime: '2026-01-10T10:00:00.000Z',
      });

      await post('/admin/replay/preview', {
        filters: {},
        overrides: {},
      }).expect(200);

      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        0,
      );
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('POST /admin/replay — validation του candidate config', () => {
    beforeEach(async () => {
      await seedMessage('msg-1', {
        sentPrompt: 'κείμενο',
        receivedTime: '2026-01-10T10:00:00.000Z',
      });
    });

    it('απορρίπτει άγνωστο κλειδί override με 422', async () => {
      const response = await post('/admin/replay', {
        filters: {},
        overrides: { promptVersion: 'v9' },
      }).expect(422);

      expect(errorBody(response).errors?.[0].param).toBe(
        'overrides.promptVersion',
      );
      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        0,
      );
    });

    it('απορρίπτει override εκτός εύρους με 422', async () => {
      const response = await post('/admin/replay', {
        filters: {},
        overrides: { temperature: 5 },
      }).expect(422);

      expect(errorBody(response).errors?.[0].param).toBe(
        'overrides.temperature',
      );
    });

    /** D10: 500 zod failures με χρέωση είναι αποτέλεσμα που ξέρουμε ήδη. */
    it('απορρίπτει μοντέλο χωρίς structured_outputs με 422 και ρητή αιτία', async () => {
      mockModels(['temperature']);

      const response = await post('/admin/replay', {
        filters: {},
        overrides: { model: CANDIDATE_MODEL },
      }).expect(422);

      expect(errorBody(response).errors?.[0].message).toContain(
        'structured_outputs',
      );
      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        0,
      );
    });

    /** D19: μπλοκάρει μόνο το βέβαιο «όχι». */
    it('προχωρά όταν το discovery είναι unreachable', async () => {
      nock(OPENROUTER_HOST)
        .get(`${OPENROUTER_BASE_PATH}/models`)
        .reply(503, 'κάτι πήγε στραβά');

      await post('/admin/replay', {
        filters: {},
        overrides: { model: CANDIDATE_MODEL },
      }).expect(201);

      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        1,
      );
    });

    it('γίνεται 422 όταν κανένα μήνυμα δεν είναι αναπαράξιμο', async () => {
      const response = await post('/admin/replay', {
        filters: { from: '2030-01-01T00:00:00.000Z' },
        overrides: {},
      }).expect(422);

      expect(errorBody(response).message).toContain(
        'Κανένα αναπαράξιμο μήνυμα',
      );
      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        0,
      );
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('ο κύκλος: create → μετρητές → λίστα → λεπτομέρεια → αποτελέσματα', () => {
    let runId: string;

    beforeEach(async () => {
      await seedMessage('msg-1', {
        sentPrompt: 'το κείμενο 1',
        receivedTime: '2026-01-10T10:00:00.000Z',
      });
      await seedMessage('msg-2', {
        sentPrompt: 'το κείμενο 2',
        receivedTime: '2026-01-11T10:00:00.000Z',
      });
      mockModels(['structured_outputs', 'temperature']);

      const created = await post('/admin/replay', {
        filters: { status: 'TICKETED', limit: 100 },
        overrides: { model: CANDIDATE_MODEL, temperature: 0.2 },
      }).expect(201);

      runId = (created.body as ReplayRunDetailView).id;
    });

    it('δημιουργεί PENDING run με το candidate config επιλυμένο', async () => {
      const response = await get(`/admin/replay/${runId}`).expect(200);
      const run = response.body as ReplayRunDetailView;

      expect(run.status).toBe('PENDING');
      expect(run.candidateConfig).toEqual({
        model: CANDIDATE_MODEL,
        temperature: 0.2,
        // Ό,τι δεν στάλθηκε κρατά την τιμή της παραγωγής (D19).
        llmSupportConfidenceThreshold: 0.75,
        llmNotSupportConfidenceThreshold: 0.85,
        llmDepartmentConfidenceThreshold: 0.7,
        llmSkippedRuleConfidenceThreshold: 0.7,
        zohoDeskDepartments: [],
        zohoMailSkippedRules: [],
        zohoDeskPriorities: [],
      });
      expect(run.filters).toEqual({ status: 'TICKETED', limit: 100 });
      expect(run.counters).toMatchObject({
        matched: 2,
        eligible: 2,
        ineligible: 0,
        processed: 0,
      });
      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it('δεύτερο create με ενεργό run γίνεται 409 με το id του', async () => {
      mockModels(['structured_outputs']);

      const response = await post('/admin/replay', {
        filters: {},
        overrides: { model: CANDIDATE_MODEL },
      }).expect(409);

      expect(errorBody(response).activeRunId).toBe(runId);
      expect(await connection.collection('replay_runs').countDocuments()).toBe(
        1,
      );
    });

    it('η λίστα και η λεπτομέρεια δείχνουν τους μετρητές του κύκλου', async () => {
      // Ο κύκλος του T88, προσομοιωμένος: δύο μηνύματα επεξεργασμένα, το ένα
      // άλλαξε απόφαση.
      await runs.incrementCounters(runId, { processed: 2, changed: 1 });
      await runs.markRunning(runId);
      await runs.markDone(runId);

      const list = (await get('/admin/replay').expect(200))
        .body as ReplayRunListView;

      expect(list).toMatchObject({ total: 1, page: 1, pageSize: 25 });
      expect(list.items[0].id).toBe(runId);
      expect(list.items[0].status).toBe('DONE');
      expect(list.items[0].counters).toMatchObject({
        processed: 2,
        changed: 1,
      });

      const detail = (await get(`/admin/replay/${runId}`).expect(200))
        .body as ReplayRunDetailView;

      expect(detail.counters.processed).toBe(2);
      expect(detail.promptVersion).toEqual(expect.any(String));
      expect(detail.settingsVersion).toBe(11);
      expect(detail.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('τα αποτελέσματα φιλτράρονται με το changed και δείχνουν το μήνυμα', async () => {
      await results.insert({
        runId,
        auditId: 'audit-1',
        zohoMessageId: 'msg-1',
        oldDecision: {
          classification: classification(0.6),
          status: 'TICKETED',
          decisionPath: 'LLM',
        },
        newDecision: {
          classification: classification(0.95),
          outcome: { kind: 'CREATE_TICKET' },
        },
        changed: true,
        changedFields: ['confidence'],
        usage: { inputTokens: 900, outputTokens: 70 },
      });
      await results.insert({
        runId,
        auditId: 'audit-2',
        zohoMessageId: 'msg-2',
        oldDecision: {
          classification: classification(0.9),
          status: 'TICKETED',
          decisionPath: 'LLM',
        },
        newDecision: {
          classification: classification(0.9),
          outcome: { kind: 'CREATE_TICKET' },
        },
        changed: false,
        changedFields: [],
        usage: { inputTokens: 800, outputTokens: 60 },
      });

      const all = (await get(`/admin/replay/${runId}/results`).expect(200))
        .body as ReplayResultsView;
      expect(all.total).toBe(2);

      const changed = (
        await get(`/admin/replay/${runId}/results?changed=true`).expect(200)
      ).body as ReplayResultsView;
      expect(changed.total).toBe(1);
      expect(changed.items[0].zohoMessageId).toBe('msg-1');
      expect(changed.items[0].changedFields).toEqual(['confidence']);
      // Το join του T89: το UI δείχνει θέμα και αποστολέα χωρίς δεύτερη κλήση.
      expect(changed.items[0].message).toEqual({
        subject: 'Θέμα του msg-1',
        fromAddress: 'msg-1@example.com',
        receivedTime: '2026-01-10T10:00:00.000Z',
      });

      const unchanged = (
        await get(`/admin/replay/${runId}/results?changed=false`).expect(200)
      ).body as ReplayResultsView;
      expect(unchanged.total).toBe(1);
      expect(unchanged.items[0].zohoMessageId).toBe('msg-2');
    });

    /** D34: καμία τρίτη μόνιμη αποθήκη λογοκριμένου κειμένου, ούτε στο wire. */
    it('δεν επιστρέφει ποτέ sentPrompt στα αποτελέσματα', async () => {
      await results.insert({
        runId,
        auditId: 'audit-1',
        zohoMessageId: 'msg-1',
        oldDecision: {
          classification: classification(0.6),
          status: 'TICKETED',
          decisionPath: 'LLM',
        },
        newDecision: null,
        changed: false,
        changedFields: [],
        usage: null,
        error: 'SCHEMA_MISMATCH',
      });

      const response = await get(`/admin/replay/${runId}/results`).expect(200);

      expect(JSON.stringify(response.body)).not.toContain('sentPrompt');
      expect(JSON.stringify(response.body)).not.toContain('το κείμενο 1');
      expect((response.body as ReplayResultsView).items[0]).toMatchObject({
        auditId: 'audit-1',
        newDecision: null,
        usage: null,
        error: 'SCHEMA_MISMATCH',
      });
    });

    it('απορρίπτει άγνωστη τιμή του changed με 422', async () => {
      await get(`/admin/replay/${runId}/results?changed=isws`).expect(422);
    });
  });

  describe('άγνωστα ids', () => {
    it('γίνεται 404 σε run που δεν υπάρχει', async () => {
      await get('/admin/replay/507f1f77bcf86cd799439011').expect(404);
      await get('/admin/replay/507f1f77bcf86cd799439011/results').expect(404);
    });

    it('γίνεται 404 και όχι 500 σε id που δεν είναι ObjectId', async () => {
      await get('/admin/replay/den-einai-id').expect(404);
    });
  });
});
