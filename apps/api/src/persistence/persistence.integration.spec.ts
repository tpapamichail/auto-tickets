import { Test } from '@nestjs/testing';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from './persistence.module';
import { ProcessedMessage } from './schemas/processed-message.schema';
import {
  ThreadTicketMap,
  ThreadTicketMapDocument,
} from './schemas/thread-ticket-map.schema';
import { OauthToken } from './schemas/oauth-token.schema';
import { ClassificationAudit } from './schemas/classification-audit.schema';

describe('Persistence — Mongo schemas & indexes (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());

    // Τα unique indexes δημιουργούνται ασύγχρονα από τη Mongoose· χωρίς να
    // περιμένουμε ρητά το syncIndexes() το test θα έβλεπε ψευδές πράσινο
    // (duplicate inserts θα περνούσαν αθόρυβα πριν χτιστεί το index).
    await connection.syncIndexes();
  }, 60_000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  afterEach(async () => {
    if (connection?.db) {
      const collections = await connection.db.collections();
      for (const collection of collections) {
        await collection.deleteMany({});
      }
    }
  });

  describe('processed_messages', () => {
    it('δημιουργεί unique index στο zohoMessageId στο boot', async () => {
      const indexes = await connection
        .collection('processed_messages')
        .indexes();

      const messageIdIndex = indexes.find(
        (idx) => idx.key && idx.key.zohoMessageId === 1,
      );

      expect(messageIdIndex).toBeDefined();
      expect(messageIdIndex?.unique).toBe(true);
      expect(messageIdIndex?.sparse).not.toBe(true);
    });

    it('δημιουργεί compound index { status, updatedAt } για τον claim reaper', async () => {
      const indexes = await connection
        .collection('processed_messages')
        .indexes();

      const reaperIndex = indexes.find(
        (idx) =>
          idx.key &&
          Object.keys(idx.key).length === 2 &&
          idx.key.status === 1 &&
          idx.key.updatedAt === 1,
      );

      expect(reaperIndex).toBeDefined();
    });

    /**
     * Η λίστα του `GET /admin/messages` (T42) φιλτράρει κατά `status` και
     * ταξινομεί πάντα κατά `receivedTime` φθίνουσα. Με μόνο το `{status,
     * updatedAt}` του reaper, η Mongo θα ταξινομούσε στη μνήμη κάθε σελίδα.
     */
    it('δημιουργεί compound index { status, receivedTime } για τη λίστα του admin', async () => {
      const indexes = await connection
        .collection('processed_messages')
        .indexes();

      const listIndex = indexes.find(
        (idx) =>
          idx.key &&
          Object.keys(idx.key).length === 2 &&
          idx.key.status === 1 &&
          idx.key.receivedTime === -1,
      );

      expect(listIndex).toBeDefined();
    });

    it('πετά duplicate key error (11000) σε δεύτερο insertOne με ίδιο zohoMessageId', async () => {
      const collection = connection.collection('processed_messages');

      const doc = {
        zohoMessageId: 'msg-123',
        zohoThreadId: 'thread-1',
        folderId: 'folder-1',
        fromAddress: 'buyer@example.com',
        subject: 'Ενδιαφέρομαι για το όχημα',
        receivedTime: new Date(),
        status: 'CLAIMED',
        decisionPath: null,
        decision: null,
        deskTicketId: null,
        attempts: 0,
        lastError: null,
        shadowMode: false,
      };

      await collection.insertOne({ ...doc });

      await expect(
        collection.insertOne({ ...doc, zohoThreadId: 'thread-2' }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('επιτρέπει δύο εγγραφές με διαφορετικό zohoMessageId', async () => {
      const model = connection.model(ProcessedMessage.name);

      await model.create({
        zohoMessageId: 'msg-A',
        zohoThreadId: 'thread-A',
        folderId: 'folder-1',
        fromAddress: 'a@example.com',
        subject: 'A',
        receivedTime: new Date(),
        status: 'CLAIMED',
        attempts: 0,
        shadowMode: false,
      });

      await expect(
        model.create({
          zohoMessageId: 'msg-B',
          zohoThreadId: 'thread-B',
          folderId: 'folder-1',
          fromAddress: 'b@example.com',
          subject: 'B',
          receivedTime: new Date(),
          status: 'CLAIMED',
          attempts: 0,
          shadowMode: false,
        }),
      ).resolves.toBeDefined();

      const count = await model.countDocuments();
      expect(count).toBe(2);
    });
  });

  describe('thread_ticket_map', () => {
    it('δημιουργεί unique index στο zohoThreadId στο boot', async () => {
      const indexes = await connection
        .collection('thread_ticket_map')
        .indexes();

      const threadIdIndex = indexes.find(
        (idx) => idx.key && idx.key.zohoThreadId === 1,
      );

      expect(threadIdIndex).toBeDefined();
      expect(threadIdIndex?.unique).toBe(true);
      expect(threadIdIndex?.sparse).not.toBe(true);
    });

    it('πετά duplicate key error (11000) σε δεύτερο insertOne με ίδιο zohoThreadId', async () => {
      const collection = connection.collection('thread_ticket_map');

      const doc = {
        zohoThreadId: 'thread-dup',
        deskTicketId: 'ticket-1',
        contactId: null,
      };

      await collection.insertOne({ ...doc });

      await expect(
        collection.insertOne({ ...doc, deskTicketId: 'ticket-2' }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('επιτρέπει contactId να είναι null', async () => {
      const model = connection.model<ThreadTicketMapDocument>(
        ThreadTicketMap.name,
      );

      const created = await model.create({
        zohoThreadId: 'thread-null-contact',
        deskTicketId: 'ticket-x',
        contactId: null,
      });

      expect(created.contactId).toBeNull();
    });
  });

  describe('oauth_tokens', () => {
    it('δημιουργεί unique index στο service στο boot', async () => {
      const indexes = await connection.collection('oauth_tokens').indexes();

      const serviceIndex = indexes.find(
        (idx) => idx.key && idx.key.service === 1,
      );

      expect(serviceIndex).toBeDefined();
      expect(serviceIndex?.unique).toBe(true);
      expect(serviceIndex?.sparse).not.toBe(true);
    });

    it('πετά duplicate key error (11000) σε δεύτερη εγγραφή με ίδιο service (D2: μία ανά service)', async () => {
      const collection = connection.collection('oauth_tokens');

      const doc = {
        service: 'MAIL',
        accessToken: 'encrypted-token-1',
        expiresAt: new Date(Date.now() + 3600_000),
      };

      await collection.insertOne({ ...doc });

      await expect(
        collection.insertOne({ ...doc, accessToken: 'encrypted-token-2' }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('επιτρέπει μία εγγραφή MAIL και μία DESK ταυτόχρονα (D2)', async () => {
      const model = connection.model(OauthToken.name);

      await model.create({
        service: 'MAIL',
        accessToken: 'enc-mail',
        expiresAt: new Date(Date.now() + 3600_000),
      });

      await expect(
        model.create({
          service: 'DESK',
          accessToken: 'enc-desk',
          expiresAt: new Date(Date.now() + 3600_000),
        }),
      ).resolves.toBeDefined();

      const count = await model.countDocuments();
      expect(count).toBe(2);
    });
  });

  describe('classification_audit', () => {
    it('επιτρέπει πολλαπλές εγγραφές για το ίδιο zohoMessageId (append-only, όχι unique)', async () => {
      const model = connection.model(ClassificationAudit.name);

      const base = {
        zohoMessageId: 'msg-audit-1',
        redactedInput: 'input',
        rawResponse: '{}',
        parsedResult: { category: 'test' },
        model: 'some-model',
        inputTokens: 10,
        outputTokens: 5,
        latencyMs: 123,
        promptVersion: 'v1',
      };

      await model.create(base);
      await model.create(base);

      const count = await model.countDocuments({
        zohoMessageId: 'msg-audit-1',
      });
      expect(count).toBe(2);
    });

    it('δεν έχει TTL index (είναι append-only ιστορικό)', async () => {
      const indexes = await connection
        .collection('classification_audit')
        .indexes();

      const ttlIndex = indexes.find(
        (idx) => typeof idx.expireAfterSeconds === 'number',
      );

      expect(ttlIndex).toBeUndefined();
    });
  });
});
