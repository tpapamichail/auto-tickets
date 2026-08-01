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
  ReplayResult,
  ReplayResultDocument,
} from '../schemas/replay-result.schema';
import {
  InsertReplayResultInput,
  ReplayResultRepository,
} from './replay-result.repository';

describe('ReplayResultRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ReplayResultRepository;
  let model: Model<ReplayResultDocument>;

  const baseInput = (
    overrides: Partial<InsertReplayResultInput> = {},
  ): InsertReplayResultInput => ({
    runId: 'run-1',
    auditId: 'audit-1',
    zohoMessageId: 'msg-1',
    oldDecision: {
      classification: null,
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
    },
    newDecision: {
      classification: {
        isSupportRequest: true,
        confidence: 0.9,
        reasoning: 'δοκιμή',
        category: 'hosting',
        priority: 'Normal',
        suggestedSubject: 'θέμα',
        summary: 'περίληψη',
        containsCredentials: false,
      },
      outcome: { kind: 'CREATE_TICKET' },
    },
    changed: true,
    changedFields: ['category'],
    usage: { inputTokens: 100, outputTokens: 20 },
    ...overrides,
  });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [ReplayResultRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ReplayResultRepository);
    model = moduleRef.get<Model<ReplayResultDocument>>(
      getModelToken(ReplayResult.name),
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
    // Το join του `list` διαβάζει `processed_messages` — μένουν από test σε
    // test αν δεν καθαριστούν εδώ.
    await connection.collection('processed_messages').deleteMany({});
  });

  describe('insert', () => {
    it('αποθηκεύει ένα αποτέλεσμα με όλα τα πεδία', async () => {
      const input = baseInput();
      await repository.insert(input);

      const stored = await model.collection.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.runId).toBe('run-1');
      expect(stored?.auditId).toBe('audit-1');
      expect(stored?.changed).toBe(true);
      expect(stored?.changedFields).toEqual(['category']);
      expect(stored?.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
    });

    it('αποθηκεύει αποτέλεσμα αποτυχημένου μηνύματος (newDecision null, error)', async () => {
      const input = baseInput({
        newDecision: null,
        changed: false,
        changedFields: [],
        usage: null,
        error: 'SCHEMA_MISMATCH',
      });
      await repository.insert(input);

      const stored = await model.collection.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.newDecision).toBeNull();
      expect(stored?.usage).toBeNull();
      expect(stored?.error).toBe('SCHEMA_MISMATCH');
    });

    /**
     * T86 acceptance: το «όχι τρίτο αντίγραφο prompt» (D34) είναι ιδιότητα
     * του schema, όχι ευχή — `strict: 'throw'` πρέπει να απορρίπτει την
     * απόπειρα.
     */
    it('απορρίπτει πεδίο sentPrompt — το schema είναι strict', async () => {
      const withLeakedPrompt = {
        ...baseInput(),
        sentPrompt: 'κείμενο email που δεν έπρεπε να αποθηκευτεί ξανά',
      };

      await expect(
        repository.insert(
          withLeakedPrompt as unknown as InsertReplayResultInput,
        ),
      ).rejects.toThrow();

      const count = await model.countDocuments({ zohoMessageId: 'msg-1' });
      expect(count).toBe(0);
    });
  });

  describe('list', () => {
    const seed = async (
      zohoMessageId: string,
      changed: boolean,
      createdAt: string,
    ): Promise<void> => {
      await model.collection.insertOne({
        ...baseInput({ zohoMessageId, changed }),
        createdAt: new Date(createdAt),
      });
    };

    it('σελιδοποιεί τα αποτελέσματα ενός run', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');
      await seed('msg-2', false, '2026-01-01T10:01:00Z');
      await seed('msg-3', true, '2026-01-01T10:02:00Z');

      const page = await repository.list({
        runId: 'run-1',
        page: 1,
        pageSize: 2,
      });

      expect(page.total).toBe(3);
      expect(page.items).toHaveLength(2);
      expect(page.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-1',
        'msg-2',
      ]);
    });

    it('φιλτράρει με changed: true', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');
      await seed('msg-2', false, '2026-01-01T10:01:00Z');
      await seed('msg-3', true, '2026-01-01T10:02:00Z');

      const page = await repository.list({
        runId: 'run-1',
        changed: true,
        page: 1,
        pageSize: 10,
      });

      expect(page.total).toBe(2);
      expect(page.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-1',
        'msg-3',
      ]);
    });

    it('φιλτράρει με changed: false', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');
      await seed('msg-2', false, '2026-01-01T10:01:00Z');

      const page = await repository.list({
        runId: 'run-1',
        changed: false,
        page: 1,
        pageSize: 10,
      });

      expect(page.total).toBe(1);
      expect(page.items[0].zohoMessageId).toBe('msg-2');
    });

    /**
     * T89 — η λίστα diffs διαβάζεται από άνθρωπο: σκέτα `zohoMessageId` δεν
     * λένε τίποτα. Το join γίνεται **εδώ**, με μία ανάγνωση ανά σελίδα, αντί
     * για μία κλήση ανά γραμμή από το UI.
     */
    it('συνοδεύει κάθε γραμμή με το θέμα και τον αποστολέα του μηνύματος', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');
      await connection.collection('processed_messages').insertOne({
        zohoMessageId: 'msg-1',
        subject: 'Δεν ανοίγει το site μου',
        fromAddress: 'pelatis@example.com',
        receivedTime: new Date('2025-12-31T08:00:00Z'),
        status: 'TICKETED',
      });

      const page = await repository.list({
        runId: 'run-1',
        page: 1,
        pageSize: 10,
      });

      expect(page.items[0].message).toEqual({
        subject: 'Δεν ανοίγει το site μου',
        fromAddress: 'pelatis@example.com',
        receivedTime: new Date('2025-12-31T08:00:00Z'),
      });
    });

    /** Ρητό «δεν βρέθηκε», ποτέ κενά πεδία που μοιάζουν με άδειο θέμα. */
    it('δίνει null message όταν το μήνυμα δεν υπάρχει στο read-model', async () => {
      await seed('msg-missing', true, '2026-01-01T10:00:00Z');

      const page = await repository.list({
        runId: 'run-1',
        page: 1,
        pageSize: 10,
      });

      expect(page.items[0].message).toBeNull();
    });

    /** Χωρίς `_id` το wire δεν έχει `id` να δώσει στη γραμμή (T89). */
    it('επιστρέφει το _id κάθε γραμμής', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');

      const page = await repository.list({
        runId: 'run-1',
        page: 1,
        pageSize: 10,
      });

      expect(page.items[0]._id).toBeDefined();
    });

    it('δεν επιστρέφει αποτελέσματα άλλου run', async () => {
      await seed('msg-1', true, '2026-01-01T10:00:00Z');
      await model.collection.insertOne({
        ...baseInput({ runId: 'other-run', zohoMessageId: 'msg-other' }),
        createdAt: new Date('2026-01-01T10:05:00Z'),
      });

      const page = await repository.list({
        runId: 'run-1',
        page: 1,
        pageSize: 10,
      });

      expect(page.total).toBe(1);
      expect(page.items[0].zohoMessageId).toBe('msg-1');
    });
  });
});
