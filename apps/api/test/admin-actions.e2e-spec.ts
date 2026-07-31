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
import { DismissExecutor } from '../src/admin/actions/dismiss.executor';
import { BearerGuard } from '../src/admin/bearer.guard';
import { AppConfigService } from '../src/config/app-config.service';
import { SettingsService } from '../src/config/settings.service';
import type { SettingsSnapshot } from '../src/config/settings.types';
import { PersistenceModule } from '../src/persistence/persistence.module';
import {
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../src/persistence/schemas/processed-message.schema';
import { ZohoMailClient } from '../src/zoho/mail/zoho-mail.client';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';
const MESSAGE_ID = 'zoho-msg-1';
const SKIPPED_FOLDER_ID = 'folder-skipped';

interface ErrorBody {
  statusCode: number;
  message?: string;
  reason?: string;
  currentStatus?: string;
  requiredStatus?: string;
}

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

  let snapshot: SettingsSnapshot;

  const mail = {
    applyLabel: jest.fn().mockResolvedValue(undefined),
    moveToFolder: jest.fn().mockResolvedValue(undefined),
    markAsRead: jest.fn().mockResolvedValue(undefined),
  };

  const post = (path: string) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const dismiss = () => post(`/admin/messages/${MESSAGE_ID}/actions/dismiss`);

  const seed = async (
    overrides: Partial<ProcessedMessage> = {},
  ): Promise<void> => {
    await messages.create({
      zohoMessageId: MESSAGE_ID,
      folderId: 'folder-inbox',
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

  const stored = () => messages.findOne({ zohoMessageId: MESSAGE_ID }).lean();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      controllers: [ActionsController],
      providers: [
        ActionsService,
        DismissExecutor,
        BearerGuard,
        { provide: ZohoMailClient, useValue: mail },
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
    jest.clearAllMocks();
    snapshot = {
      shadowMode: false,
      deskWritesEnabled: true,
      zohoMailSkippedDisposition: 'move',
      zohoMailSkippedFolderId: SKIPPED_FOLDER_ID,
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

  /**
   * Τα δύο routes υπάρχουν από το T81 ώστε τα T82/T83 να ξεκινήσουν από
   * κόκκινο test — και ώστε το UI να μη βλέπει `404`, που θα ήταν αδιάκριτο
   * από λάθος URL.
   */
  describe('approve / rerun — δηλωμένα, ανυλοποίητα', () => {
    it('το approve απαντά 501', async () => {
      await seed();

      await post(`/admin/messages/${MESSAGE_ID}/actions/approve`).expect(501);

      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });

    it('το rerun απαντά 501', async () => {
      await seed();

      await post(`/admin/messages/${MESSAGE_ID}/actions/rerun`).expect(501);

      expect((await stored())?.status).toBe('NEEDS_REVIEW');
    });
  });
});
