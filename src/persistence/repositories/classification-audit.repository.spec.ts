import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import {
  ClassificationAudit,
  ClassificationAuditDocument,
} from '../schemas/classification-audit.schema';
import {
  AuditRecord,
  ClassificationAuditRepository,
} from './classification-audit.repository';

describe('ClassificationAuditRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ClassificationAuditRepository;
  let model: Model<ClassificationAuditDocument>;

  const record: AuditRecord = {
    zohoMessageId: 'msg-audit-1',
    redactedInput: 'input χωρίς ευαίσθητα δεδομένα',
    rawResponse: '{}',
    parsedResult: { category: 'test' },
    model: 'some-model',
    inputTokens: 10,
    outputTokens: 5,
    latencyMs: 123,
    promptVersion: 'v1',
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [ClassificationAuditRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ClassificationAuditRepository);
    model = moduleRef.get<Model<ClassificationAuditDocument>>(
      getModelToken(ClassificationAudit.name),
    );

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
    await model.deleteMany({});
  });

  describe('append', () => {
    it('αποθηκεύει νέα εγγραφή audit με όλα τα πεδία', async () => {
      await repository.append(record);

      // Native driver αντί για Mongoose document: το πεδίο σχήματος `model`
      // (όνομα LLM μοντέλου) συγκρούεται ονομαστικά με τη μέθοδο
      // `Document.prototype.model`.
      const stored = await model.collection.findOne({
        zohoMessageId: 'msg-audit-1',
      });
      expect(stored?.model).toBe('some-model');
      expect(stored?.parsedResult).toEqual({ category: 'test' });
      expect(stored?.inputTokens).toBe(10);
    });

    it('επιτρέπει πολλαπλές εγγραφές για το ίδιο zohoMessageId (append-only, χωρίς unique constraint)', async () => {
      await repository.append(record);
      await repository.append(record);

      const count = await model.countDocuments({
        zohoMessageId: 'msg-audit-1',
      });
      expect(count).toBe(2);
    });
  });

  it('δεν εκθέτει καμία μέθοδο update/delete πάνω σε υπάρχουσα εγγραφή', () => {
    const exposed = repository as unknown as Record<string, unknown>;
    expect(exposed.update).toBeUndefined();
    expect(exposed.updateOne).toBeUndefined();
    expect(exposed.delete).toBeUndefined();
    expect(exposed.deleteOne).toBeUndefined();
    expect(exposed.remove).toBeUndefined();
  });
});
