import { INestApplication } from '@nestjs/common';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import type { OperatorActionResponse } from '@auto-tickets/shared';

import { ActionsController } from '../src/admin/actions/actions.controller';
import { ActionsService } from '../src/admin/actions/actions.service';
import { ApproveExecutor } from '../src/admin/actions/approve.executor';
import { DismissExecutor } from '../src/admin/actions/dismiss.executor';
import { RerunExecutor } from '../src/admin/actions/rerun.executor';
import { BearerGuard } from '../src/admin/bearer.guard';
import { AppConfigService } from '../src/config/app-config.service';
import { SettingsService } from '../src/config/settings.service';
import type { SettingsSnapshot } from '../src/config/settings.types';
import { PersistenceModule } from '../src/persistence/persistence.module';
import { TRIAGE_QUEUE } from '../src/queue/queue.constants';
import { ClassificationAudit } from '../src/persistence/schemas/classification-audit.schema';
import {
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../src/persistence/schemas/processed-message.schema';
import { ZohoDeskClient } from '../src/zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../src/zoho/mail/zoho-mail.client';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';
const MESSAGE_ID = 'zoho-msg-1';
const SKIPPED_FOLDER_ID = 'folder-skipped';
const TICKETED_FOLDER_ID = 'folder-ticketed';
const INBOX_FOLDER_ID = 'folder-inbox';
const DEPARTMENT_ID = 'dept-77';
const TICKET_ID = 'TCK-9';

interface ErrorBody {
  statusCode: number;
  message?: string;
  reason?: string;
  missing?: string[];
  currentStatus?: string;
  requiredStatus?: string;
}

/** Η κρίση του μοντέλου, όπως κάθεται στο `classification_audit`. */
const PARSED_RESULT = {
  isSupportRequest: true,
  confidence: 0.62,
  reasoning: 'δεν είμαι σίγουρο',
  category: 'hosting',
  priority: 'urgent',
  suggestedSubject: 'Το site δεν ανοίγει',
  summary: 'Ο πελάτης αναφέρει downtime',
  containsCredentials: false,
  department: 'hosting-team',
  departmentConfidence: 0.9,
};

/**
 * **End-to-end των ενεργειών χειριστή** (T81/D33) πάνω σε αληθινή Mongo.
 *
 * Τι είναι πραγματικό: η Mongo (`MongoMemoryServer`), το schema με το
 * `operatorActions[]`, το conditional update του repository, ο guard του
 * σκαλιού λειτουργίας και ο controller με τον `BearerGuard`.
 *
 * Τι είναι mocked, πάντα: **κάθε** εξωτερικό service. Ο `ZohoMailClient` είναι
 * jest mock — καμία δικτυακή κλήση — και ο `SettingsService` επιστρέφει ένα
 * snapshot που τα tests αλλάζουν για να δοκιμάσουν τα σκαλιά του D29.
 */
describe('Ενέργειες χειριστή στο /admin/messages/:id/actions (e2e)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let app: INestApplication<App>;
  let messages: Model<ProcessedMessageDocument>;
  let audits: Model<ClassificationAudit>;

  let snapshot: SettingsSnapshot;

  const mail = {
    applyLabel: jest.fn().mockResolvedValue(undefined),
    moveToFolder: jest.fn().mockResolvedValue(undefined),
    markAsRead: jest.fn().mockResolvedValue(undefined),
    getContent: jest.fn().mockResolvedValue('<p>Το site μου δεν ανοίγει</p>'),
    getOriginalMessage: jest.fn().mockResolvedValue(''),
  };

  /**
   * Η ουρά είναι mock — καμία σύνδεση Redis σε e2e: ό,τι μας ενδιαφέρει είναι
   * **τι** ζητήθηκε να μπει (jobId, payload), όχι το BullMQ.
   */
  const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };

  const desk = {
    findContactByEmail: jest.fn().mockResolvedValue({ id: 'contact-1' }),
    createContact: jest.fn().mockResolvedValue({ id: 'contact-new' }),
    createTicket: jest.fn().mockResolvedValue({ id: TICKET_ID }),
    associateTags: jest.fn().mockResolvedValue(undefined),
    uploadAttachment: jest.fn().mockResolvedValue({ id: 'att-1' }),
    addComment: jest.fn().mockResolvedValue(undefined),
  };

  const post = (path: string) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const dismiss = () => post(`/admin/messages/${MESSAGE_ID}/actions/dismiss`);

  const approve = (body?: Record<string, unknown>) => {
    const call = post(`/admin/messages/${MESSAGE_ID}/actions/approve`);
    return body === undefined ? call : call.send(body);
  };

  const rerun = () => post(`/admin/messages/${MESSAGE_ID}/actions/rerun`);

  const seed = async (
    overrides: Partial<ProcessedMessage> = {},
  ): Promise<void> => {
    await messages.create({
      zohoMessageId: MESSAGE_ID,
      zohoThreadId: 'thread-9',
      folderId: INBOX_FOLDER_ID,
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν ανοίγει το site μου',
      receivedTime: new Date('2026-07-30T09:00:00Z'),
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
      attempts: 1,
      shadowMode: false,
      ...overrides,
    });
  };

  /** Μια εγγραφή audit — η κρίση από την οποία ξεκινά το approve. */
  const seedAudit = async (
    parsedResult: Record<string, unknown> | null = PARSED_RESULT,
  ): Promise<void> => {
    await audits.create({
      zohoMessageId: MESSAGE_ID,
      redactedInput: 'λογοκριμένο κείμενο',
      sentPrompt: 'prompt',
      rawResponse: '{}',
      parsedResult,
      model: 'vendor/model-x',
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 120,
      promptVersion: 'v5',
      settingsVersion: 3,
    });
  };

  const stored = () => messages.findOne({ zohoMessageId: MESSAGE_ID }).lean();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      controllers: [ActionsController],
      providers: [
        ActionsService,
        DismissExecutor,
        ApproveExecutor,
        RerunExecutor,
        BearerGuard,
        { provide: TRIAGE_QUEUE, useValue: queue },
        { provide: ZohoMailClient, useValue: mail },
        { provide: ZohoDeskClient, useValue: desk },
        {
          provide: SettingsService,
          useValue: { snapshot: () => Promise.resolve(snapshot) },
        },
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: ADMIN_TOKEN },
        },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    messages = moduleRef.get<Model<ProcessedMessageDocument>>(
      getModelToken(ProcessedMessage.name),
    );
    audits = moduleRef.get<Model<ClassificationAudit>>(
      getModelToken(ClassificationAudit.name),
    );
    await connection.syncIndexes();

    app = moduleRef.createNestApplication();
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
  }, 60_000);

  beforeEach(async () => {
    await messages.deleteMany({});
    await audits.deleteMany({});
    jest.clearAllMocks();
    snapshot = {
      shadowMode: false,
      deskWritesEnabled: true,
      maxContentChars: 4000,
      zohoDeskDefaultDepartmentId: 'dept-default',
      zohoDeskDepartments: [
        {
          key: 'hosting-team',
          label: 'Φιλοξενία',
          description: 'θέματα hosting',
          zohoDepartmentId: DEPARTMENT_ID,
        },
      ],
      zohoDeskPriorities: [
        {
          key: 'urgent',
          label: 'Επείγον',
          description: 'κάτι δεν δουλεύει',
          zohoPriority: 'High',
        },
      ],
      zohoMailSkippedDisposition: 'move',
      zohoMailSkippedFolderId: SKIPPED_FOLDER_ID,
      zohoMailTicketedDisposition: 'move',
      zohoMailTicketedFolderId: TICKETED_FOLDER_ID,
    } as unknown as SettingsSnapshot;
  });

  describe('dismiss', () => {
    it('κλείνει το NEEDS_REVIEW ως SKIPPED, το τακτοποιεί και γράφει ίχνος', async () => {
      await seed();

      const response = await dismiss().expect(200);
      const body = response.body as OperatorActionResponse;

      expect(body.status).toBe('SKIPPED');
      expect(body.decisionPath).toBe('OPERATOR');
      expect(body.action).toMatchObject({ action: 'DISMISS', outcome: 'OK' });
      expect(body.operatorActions).toHaveLength(1);

      expect(mail.moveToFolder).toHaveBeenCalledWith(
        MESSAGE_ID,
        SKIPPED_FOLDER_ID,
      );
      expect(mail.markAsRead).toHaveBeenCalledWith(MESSAGE_ID);

      const document = await stored();
      expect(document?.status).toBe('SKIPPED');
      expect(document?.decisionPath).toBe('OPERATOR');
      expect(document?.operatorActions?.[0]).toMatchObject({
        action: 'DISMISS',
        outcome: 'OK',
      });
    });

    it('δεύτερο dismiss απαντά 409 και δεν ξαναγγίζει το Zoho', async () => {
      await seed();
      await dismiss().expect(200);
      jest.clearAllMocks();

      const response = await dismiss().expect(409);
      const body = response.body as ErrorBody;

      expect(body.currentStatus).toBe('SKIPPED');
      expect(body.requiredStatus).toBe('NEEDS_REVIEW');
      expect(mail.moveToFolder).not.toHaveBeenCalled();
      expect(mail.applyLabel).not.toHaveBeenCalled();
      expect(mail.markAsRead).not.toHaveBeenCalled();

      const document = await stored();
      expect(document?.operatorActions).toHaveLength(1);
    });

    it('μήνυμα σε TICKETED δεν δέχεται ενέργεια (D33 v1)', async () => {
      await seed({ status: 'TICKETED', deskTicketId: 'ticket-1' });

      const response = await dismiss().expect(409);

      expect((response.body as ErrorBody).currentStatus).toBe('TICKETED');
      expect(mail.moveToFolder).not.toHaveBeenCalled();
    });

    it('μήνυμα που δεν υπάρχει απαντά 404', async () => {
      await post('/admin/messages/anyparkto/actions/dismiss').expect(404);
    });

    it('σε shadow mode απαντά 422 με αιτία, χωρίς μετάβαση status', async () => {
      snapshot = { ...snapshot, shadowMode: true };
      await seed();

      const response = await dismiss().expect(422);
      const body = response.body as ErrorBody;

      expect(body.reason).toBe('SHADOW_MODE');
      expect(body.message).toContain('shadow');
      expect(mail.moveToFolder).not.toHaveBeenCalled();

      const document = await stored();
      expect(document?.status).toBe('NEEDS_REVIEW');
      expect(document?.operatorActions ?? []).toHaveLength(0);
    });

    it('αποτυχία της έκβασης αφήνει το status SKIPPED και γράφει το σφάλμα στο ίχνος', async () => {
      mail.moveToFolder.mockRejectedValueOnce(new Error('Zoho down'));
      await seed();

      const response = await dismiss().expect(200);

      expect((response.body as OperatorActionResponse).action).toMatchObject({
        outcome: 'FAILED',
        error: 'MOVE_FAILED',
      });

      const document = await stored();
      expect(document?.status).toBe('SKIPPED');
      expect(document?.operatorActions?.[0]).toMatchObject({
        outcome: 'FAILED',
        error: 'MOVE_FAILED',
      });
    });

    it('χωρίς bearer token δεν εκτελείται τίποτα', async () => {
      await seed();

      await request(app.getHttpServer())
        .post(`/admin/messages/${MESSAGE_ID}/actions/dismiss`)
        .expect(401);

      const document = await stored();
      expect(document?.status).toBe('NEEDS_REVIEW');
    });
  });

  describe('approve', () => {
    it('χωρίς σώμα φτιάχνει ticket με τα πεδία της κρίσης του μοντέλου', async () => {
      await seed();
      await seedAudit();

      const response = await approve().expect(200);
      const body = response.body as OperatorActionResponse;

      expect(body.status).toBe('TICKETED');
      expect(body.decisionPath).toBe('OPERATOR');
      expect(body.action).toMatchObject({ action: 'APPROVE', outcome: 'OK' });

      expect(mail.getContent).toHaveBeenCalledWith(MESSAGE_ID, INBOX_FOLDER_ID);
      expect(desk.createTicket).toHaveBeenCalledWith(
        expect.objectContaining({
          departmentId: DEPARTMENT_ID,
          contactId: 'contact-1',
          subject: 'Το site δεν ανοίγει',
          priority: 'High',
          description: expect.stringContaining(
            'Το site μου δεν ανοίγει',
          ) as string,
        }),
      );
      expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, ['hosting']);
      expect(mail.moveToFolder).toHaveBeenCalledWith(
        MESSAGE_ID,
        TICKETED_FOLDER_ID,
      );

      const document = await stored();
      expect(document?.status).toBe('TICKETED');
      expect(document?.decisionPath).toBe('OPERATOR');
      expect(document?.deskTicketId).toBe(TICKET_ID);
      expect(document?.operatorActions?.[0]).toMatchObject({
        action: 'APPROVE',
        outcome: 'OK',
        params: {
          category: 'hosting',
          departmentKey: 'hosting-team',
          priorityKey: 'urgent',
        },
      });
    });

    it('οι διορθώσεις του χειριστή υπερισχύουν και γράφονται στο ίχνος', async () => {
      await seed();
      await seedAudit();

      await approve({
        category: 'billing',
        subjectOverride: 'Χρέωση που δεν αναγνωρίζει ο πελάτης',
      }).expect(200);

      expect(desk.createTicket).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Χρέωση που δεν αναγνωρίζει ο πελάτης',
        }),
      );
      expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, ['billing']);

      const document = await stored();
      expect(document?.operatorActions?.[0]?.params).toMatchObject({
        category: 'billing',
        subject: 'Χρέωση που δεν αναγνωρίζει ο πελάτης',
      });
    });

    it('δεύτερο approve απαντά 409 και δεν ξαναγράφει ticket (idempotency)', async () => {
      await seed();
      await seedAudit();
      await approve().expect(200);
      jest.clearAllMocks();

      const response = await approve().expect(409);

      expect((response.body as ErrorBody).currentStatus).toBe('TICKETED');
      expect(desk.createTicket).not.toHaveBeenCalled();

      const document = await stored();
      expect(document?.operatorActions).toHaveLength(1);
    });

    it('μήνυμα χωρίς κρίση LLM και χωρίς πλήρες σώμα απαντά 422 με τα πεδία', async () => {
      await seed();

      const response = await approve().expect(422);
      const body = response.body as ErrorBody;

      expect(body.reason).toBe('CLASSIFICATION_REQUIRED');
      expect(body.missing).toEqual([
        'category',
        'departmentKey',
        'priorityKey',
      ]);
      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('ο χειριστής συμπληρώνει ό,τι λείπει και το approve περνά', async () => {
      await seed();

      await approve({
        category: 'hosting',
        departmentKey: 'hosting-team',
        priorityKey: 'urgent',
      }).expect(200);

      expect(desk.createTicket).toHaveBeenCalled();
      expect((await stored())?.status).toBe('TICKETED');
    });

    it('άγνωστο departmentKey απαντά 422 τώρα, όχι νέο NEEDS_REVIEW (D20)', async () => {
      await seed();
      await seedAudit();

      const response = await approve({ departmentKey: 'δεν-υπάρχει' }).expect(
        422,
      );

      expect((response.body as ErrorBody).reason).toBe('UNKNOWN_DEPARTMENT');
      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('άγνωστο priorityKey απαντά 422 (D31)', async () => {
      await seed();
      await seedAudit();

      const response = await approve({ priorityKey: 'δεν-υπάρχει' }).expect(
        422,
      );

      expect((response.body as ErrorBody).reason).toBe('UNKNOWN_PRIORITY');
      expect(desk.createTicket).not.toHaveBeenCalled();
    });

    it('σε shadow mode απαντά 422, χωρίς να αγγίξει το Desk', async () => {
      snapshot = { ...snapshot, shadowMode: true };
      await seed();
      await seedAudit();

      const response = await approve().expect(422);

      expect((response.body as ErrorBody).reason).toBe('SHADOW_MODE');
      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('με κλειστές τις εγγραφές προς το Desk απαντά 422 (D29)', async () => {
      snapshot = { ...snapshot, deskWritesEnabled: false };
      await seed();
      await seedAudit();

      const response = await approve().expect(422);

      expect((response.body as ErrorBody).reason).toBe('DESK_WRITES_DISABLED');
      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('μήνυμα που δεν διαβάζεται πια από το Mail: 502 και επαναφορά', async () => {
      // `Once`: το `jest.clearAllMocks()` του `beforeEach` καθαρίζει κλήσεις,
      // όχι υλοποιήσεις — μια μόνιμη απόρριψη θα μόλυνε τα επόμενα tests.
      mail.getContent.mockRejectedValueOnce(new Error('404'));
      await seed();
      await seedAudit();

      const response = await approve().expect(502);
      const body = response.body as ErrorBody;

      expect(body.reason).toBe('MAIL_UNAVAILABLE');
      expect(desk.createTicket).not.toHaveBeenCalled();

      const document = await stored();
      expect(document?.status).toBe('NEEDS_REVIEW');
      expect(document?.deskTicketId ?? null).toBeNull();
      expect(document?.operatorActions?.[0]).toMatchObject({
        action: 'APPROVE',
        outcome: 'FAILED',
        error: 'MAIL_UNAVAILABLE',
      });
    });

    it('αποτυχία της έκβασης μετά από επιτυχές ticket αφήνει TICKETED', async () => {
      mail.moveToFolder.mockRejectedValueOnce(new Error('Zoho down'));
      await seed();
      await seedAudit();

      const response = await approve().expect(200);

      expect((response.body as OperatorActionResponse).action).toMatchObject({
        outcome: 'PARTIAL',
        error: 'MOVE_FAILED',
      });

      const document = await stored();
      expect(document?.status).toBe('TICKETED');
      expect(document?.deskTicketId).toBe(TICKET_ID);
    });

    it('εγγραφή audit χωρίς κρίση δεν μετράει — απαντά 422', async () => {
      await seed();
      await seedAudit(null);

      const response = await approve().expect(422);

      expect((response.body as ErrorBody).reason).toBe(
        'CLASSIFICATION_REQUIRED',
      );
    });

    it('σώμα με άγνωστο πεδίο απορρίπτεται με 400', async () => {
      await seed();
      await seedAudit();

      await approve({ priority: 'High' }).expect(400);

      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('χωρίς bearer token δεν εκτελείται τίποτα', async () => {
      await seed();
      await seedAudit();

      await request(app.getHttpServer())
        .post(`/admin/messages/${MESSAGE_ID}/actions/approve`)
        .expect(401);

      expect(desk.createTicket).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('μήνυμα που δεν υπάρχει απαντά 404', async () => {
      await post('/admin/messages/anyparkto/actions/approve').expect(404);
    });
  });

  describe('rerun', () => {
    it('βάζει το μήνυμα ξανά στην ουρά με φρέσκια κρίση και το γράφει CLAIMED', async () => {
      await seed();

      const response = await rerun().expect(200);
      const body = response.body as OperatorActionResponse;

      expect(body.status).toBe('CLAIMED');
      expect(body.action).toMatchObject({ action: 'RERUN', outcome: 'OK' });

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith(
        'triage',
        { zohoMessageId: MESSAGE_ID, forceFreshClassification: true },
        { jobId: `mail-${MESSAGE_ID}-rerun-1` },
      );

      const document = await stored();
      expect(document?.status).toBe('CLAIMED');
      // Η απόφαση ανήκει στην pipeline που θα τρέξει — τίποτα δεν προδικάζεται.
      expect(document?.decisionPath).toBe('LLM');
      expect(document?.operatorActions?.[0]).toMatchObject({
        action: 'RERUN',
        outcome: 'OK',
      });
    });

    it('δεύτερο rerun πριν ολοκληρωθεί το πρώτο απαντά 409, χωρίς δεύτερο job', async () => {
      await seed();
      await rerun().expect(200);
      jest.clearAllMocks();

      const response = await rerun().expect(409);
      const body = response.body as ErrorBody;

      expect(body.currentStatus).toBe('CLAIMED');
      expect(body.requiredStatus).toBe('NEEDS_REVIEW');
      expect(queue.add).not.toHaveBeenCalled();

      const document = await stored();
      expect(document?.operatorActions).toHaveLength(1);
    });

    /**
     * Το BullMQ κάνει dedup στο `jobId` και κρατά τα completed 24 ώρες: δύο
     * rerun με το ίδιο id σημαίνει ότι το δεύτερο αγνοείται **σιωπηλά**.
     */
    it('δεύτερος κύκλος rerun παίρνει διαφορετικό jobId από τον πρώτο', async () => {
      await seed();
      await rerun().expect(200);

      // Η pipeline έτρεξε και το μήνυμα ξανακατέληξε σε NEEDS_REVIEW.
      await messages.updateOne(
        { zohoMessageId: MESSAGE_ID },
        { $set: { status: 'NEEDS_REVIEW' } },
      );

      await rerun().expect(200);

      expect(queue.add).toHaveBeenNthCalledWith(
        1,
        'triage',
        expect.anything(),
        { jobId: `mail-${MESSAGE_ID}-rerun-1` },
      );
      expect(queue.add).toHaveBeenNthCalledWith(
        2,
        'triage',
        expect.anything(),
        { jobId: `mail-${MESSAGE_ID}-rerun-2` },
      );
    });

    /**
     * Κανένας guard λειτουργίας (D33): το rerun δεν γράφει τίποτα προς τα έξω
     * το ίδιο — η pipeline θα εφαρμόσει ό,τι επιτρέπει το τρέχον σκαλί.
     */
    it('επιτρέπεται και σε shadow mode', async () => {
      snapshot = { ...snapshot, shadowMode: true, deskWritesEnabled: false };
      await seed();

      await rerun().expect(200);

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect((await stored())?.status).toBe('CLAIMED');
    });

    it('ουρά που δεν δέχτηκε το job: το μήνυμα γυρίζει σε NEEDS_REVIEW με το σφάλμα στο ίχνος', async () => {
      queue.add.mockRejectedValueOnce(new Error('redis κάτω'));
      await seed();

      const response = await rerun().expect(200);

      expect((response.body as OperatorActionResponse).action).toMatchObject({
        outcome: 'FAILED',
        error: 'QUEUE_UNAVAILABLE',
      });

      const document = await stored();
      expect(document?.status).toBe('NEEDS_REVIEW');
      expect(document?.lastError).toBe('QUEUE_UNAVAILABLE');
      expect(document?.operatorActions?.[0]).toMatchObject({
        action: 'RERUN',
        outcome: 'FAILED',
        error: 'QUEUE_UNAVAILABLE',
      });
    });

    it('μήνυμα σε TICKETED δεν δέχεται rerun (D33 v1)', async () => {
      await seed({ status: 'TICKETED', deskTicketId: 'ticket-1' });

      const response = await rerun().expect(409);

      expect((response.body as ErrorBody).currentStatus).toBe('TICKETED');
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('μήνυμα που δεν υπάρχει απαντά 404', async () => {
      await post('/admin/messages/anyparkto/actions/rerun').expect(404);

      expect(queue.add).not.toHaveBeenCalled();
    });

    it('χωρίς bearer token δεν εκτελείται τίποτα', async () => {
      await seed();

      await request(app.getHttpServer())
        .post(`/admin/messages/${MESSAGE_ID}/actions/rerun`)
        .expect(401);

      expect(queue.add).not.toHaveBeenCalled();
      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });
  });
});
