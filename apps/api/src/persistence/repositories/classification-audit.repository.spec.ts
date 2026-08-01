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
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../schemas/processed-message.schema';
import {
  AuditRecord,
  ClassificationAuditRepository,
} from './classification-audit.repository';

describe('ClassificationAuditRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ClassificationAuditRepository;
  let model: Model<ClassificationAuditDocument>;
  let messages: Model<ProcessedMessageDocument>;

  const record: AuditRecord = {
    zohoMessageId: 'msg-audit-1',
    redactedInput: 'input χωρίς ευαίσθητα δεδομένα',
    sentPrompt:
      'Αποστολέας: a@b.gr\nΘέμα: δοκιμή\n\ninput χωρίς ευαίσθητα δεδομένα',
    rawResponse: '{}',
    parsedResult: { category: 'test' },
    model: 'some-model',
    inputTokens: 10,
    outputTokens: 5,
    latencyMs: 123,
    promptVersion: 'v1',
    settingsVersion: 4,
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
    messages = moduleRef.get<Model<ProcessedMessageDocument>>(
      getModelToken(ProcessedMessage.name),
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
    await messages.deleteMany({});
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

    /**
     * T72 — Το `sentPrompt` πρέπει να φτάνει **αυτούσιο** στη Mongo: χωρίς
     * `@Prop` στο σχήμα, το strict mode της Mongoose θα το πέταγε σιωπηλά και
     * ο χειριστής θα έβλεπε κενό πεδίο εκεί που περίμενε το κείμενο που έφυγε.
     */
    it('αποθηκεύει το sentPrompt αυτούσιο, χωρίς περικοπή', async () => {
      await repository.append(record);

      const stored = await model.collection.findOne({
        zohoMessageId: 'msg-audit-1',
      });
      expect(stored?.sentPrompt).toBe(record.sentPrompt);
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

  describe('findLatestClassification', () => {
    /**
     * Οι εγγραφές μπαίνουν με ρητό `createdAt`: δύο `append` στο ίδιο
     * χιλιοστό θα έκαναν το «πιο πρόσφατο» θέμα τύχης, και το test θα
     * περνούσε ή θα έπεφτε ανάλογα με την ταχύτητα του μηχανήματος.
     */
    const seed = async (
      createdAt: string,
      overrides: Partial<AuditRecord> = {},
    ): Promise<void> => {
      await model.collection.insertOne({
        ...record,
        ...overrides,
        createdAt: new Date(createdAt),
      });
    };

    it('επιστρέφει την ταξινόμηση της πιο πρόσφατης εγγραφής του μηνύματος', async () => {
      await seed('2026-01-01T10:00:00Z', { parsedResult: { c: 'παλιά' } });
      await seed('2026-01-01T11:00:00Z', { parsedResult: { c: 'πρόσφατη' } });

      await expect(
        repository.findLatestClassification('msg-audit-1', 'v1'),
      ).resolves.toEqual({ c: 'πρόσφατη' });
    });

    it('αγνοεί εγγραφές χωρίς ταξινόμηση, ώστε ένα schema-miss να μη σβήνει έγκυρη προηγούμενη κρίση', async () => {
      await seed('2026-01-01T10:00:00Z', { parsedResult: { c: 'ok' } });
      await seed('2026-01-01T11:00:00Z', { parsedResult: null });

      await expect(
        repository.findLatestClassification('msg-audit-1', 'v1'),
      ).resolves.toEqual({ c: 'ok' });
    });

    it('αγνοεί ταξινομήσεις που βγήκαν με άλλη έκδοση prompt', async () => {
      await seed('2026-01-01T10:00:00Z', { promptVersion: 'v0' });

      await expect(
        repository.findLatestClassification('msg-audit-1', 'v1'),
      ).resolves.toBeNull();
    });

    it('δεν επιστρέφει ταξινόμηση άλλου μηνύματος', async () => {
      await seed('2026-01-01T10:00:00Z', { zohoMessageId: 'άλλο-μήνυμα' });

      await expect(
        repository.findLatestClassification('msg-audit-1', 'v1'),
      ).resolves.toBeNull();
    });

    it('επιστρέφει null όταν το μήνυμα δεν έχει ταξινομηθεί ποτέ', async () => {
      await expect(
        repository.findLatestClassification('msg-audit-1', 'v1'),
      ).resolves.toBeNull();
    });
  });

  describe('findByZohoMessageId (T42 — το ιστορικό στη λεπτομέρεια)', () => {
    const seedAt = async (
      createdAt: string,
      overrides: Partial<AuditRecord> = {},
    ): Promise<void> => {
      await model.collection.insertOne({
        ...record,
        ...overrides,
        createdAt: new Date(createdAt),
      });
    };

    it('επιστρέφει όλες τις εγγραφές του μηνύματος με τη νεότερη πρώτη', async () => {
      await seedAt('2026-01-01T10:00:00Z', { promptVersion: 'v1' });
      await seedAt('2026-01-01T12:00:00Z', { promptVersion: 'v3' });
      await seedAt('2026-01-01T11:00:00Z', { promptVersion: 'v2' });

      const audits = await repository.findByZohoMessageId('msg-audit-1');

      expect(audits.map((audit) => audit.promptVersion)).toEqual([
        'v3',
        'v2',
        'v1',
      ]);
    });

    /**
     * Οι αποτυχημένες κλήσεις (breaker ανοιχτός, schema-miss) είναι ακριβώς
     * αυτό που ψάχνει κάποιος στη λεπτομέρεια — δεν φιλτράρονται όπως στο
     * `findLatestClassification`.
     */
    it('περιλαμβάνει και τις εγγραφές χωρίς parsedResult', async () => {
      await seedAt('2026-01-01T10:00:00Z', { parsedResult: null });

      const audits = await repository.findByZohoMessageId('msg-audit-1');

      expect(audits).toHaveLength(1);
      expect(audits[0].parsedResult).toBeNull();
    });

    it('δεν επιστρέφει εγγραφές άλλου μηνύματος', async () => {
      await seedAt('2026-01-01T10:00:00Z', { zohoMessageId: 'άλλο-μήνυμα' });

      await expect(
        repository.findByZohoMessageId('msg-audit-1'),
      ).resolves.toEqual([]);
    });

    it('επιστρέφει κενή λίστα όταν το μήνυμα δεν έχει καθόλου audit', async () => {
      await expect(
        repository.findByZohoMessageId('msg-audit-1'),
      ).resolves.toEqual([]);
    });
  });

  /**
   * Το corpus του replay lab (D34, T87). Οι εγγραφές μπαίνουν με τον native
   * driver και ρητό `createdAt`/`receivedTime`: δύο inserts στο ίδιο
   * χιλιοστό θα έκαναν το «τελευταίο audit» θέμα τύχης.
   */
  describe('selectReplayCorpus (D34 — το corpus ενός run)', () => {
    const seedAudit = async (
      zohoMessageId: string,
      createdAt: string,
      overrides: Partial<AuditRecord> = {},
    ): Promise<void> => {
      await model.collection.insertOne({
        ...record,
        ...overrides,
        zohoMessageId,
        createdAt: new Date(createdAt),
      });
    };

    const seedMessage = async (
      zohoMessageId: string,
      receivedTime: string,
      overrides: Record<string, unknown> = {},
    ): Promise<void> => {
      await messages.collection.insertOne({
        zohoMessageId,
        zohoThreadId: null,
        folderId: 'folder-1',
        fromAddress: 'a@b.gr',
        subject: 'θέμα',
        receivedTime: new Date(receivedTime),
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        decision: null,
        deskTicketId: null,
        attempts: 1,
        lastError: null,
        shadowMode: false,
        ...overrides,
      });
    };

    it('κρατά την τελευταία εγγραφή audit ανά μήνυμα', async () => {
      await seedMessage('msg-1', '2026-02-01T10:00:00Z');
      await seedAudit('msg-1', '2026-01-01T10:00:00Z', {
        sentPrompt: 'παλιό prompt',
        parsedResult: { c: 'παλιά' },
      });
      await seedAudit('msg-1', '2026-01-01T12:00:00Z', {
        sentPrompt: 'νέο prompt',
        parsedResult: { c: 'πρόσφατη' },
      });

      const corpus = await repository.selectReplayCorpus({ limit: 100 });

      expect(corpus.matched).toBe(1);
      expect(corpus.entries).toHaveLength(1);
      expect(corpus.entries[0].sentPrompt).toBe('νέο prompt');
      expect(corpus.entries[0].classification).toEqual({ c: 'πρόσφατη' });
    });

    it('μετρά ως ineligible όσα δεν έχουν sentPrompt — ποτέ σιωπηλή παράλειψη', async () => {
      await seedMessage('msg-1', '2026-02-01T10:00:00Z');
      await seedAudit('msg-1', '2026-01-01T10:00:00Z', { sentPrompt: 'ok' });
      await seedMessage('msg-2', '2026-02-01T11:00:00Z');
      await seedAudit('msg-2', '2026-01-01T10:00:00Z', { sentPrompt: '' });
      await seedMessage('msg-3', '2026-02-01T12:00:00Z');
      await seedAudit('msg-3', '2026-01-01T10:00:00Z', { sentPrompt: '   ' });

      const corpus = await repository.selectReplayCorpus({ limit: 100 });

      expect(corpus.matched).toBe(3);
      expect(corpus.ineligible).toBe(2);
      expect(corpus.entries.map((entry) => entry.zohoMessageId)).toEqual([
        'msg-1',
      ]);
    });

    it('μια πιο πρόσφατη κλήση χωρίς sentPrompt κάνει το μήνυμα μη επιλέξιμο', async () => {
      await seedMessage('msg-1', '2026-02-01T10:00:00Z');
      await seedAudit('msg-1', '2026-01-01T10:00:00Z', { sentPrompt: 'παλιό' });
      await seedAudit('msg-1', '2026-01-01T12:00:00Z', { sentPrompt: '' });

      const corpus = await repository.selectReplayCorpus({ limit: 100 });

      expect(corpus.matched).toBe(1);
      expect(corpus.ineligible).toBe(1);
      expect(corpus.entries).toEqual([]);
    });

    it('φιλτράρει με from/to πάνω στο receivedTime του μηνύματος', async () => {
      await seedMessage('παλιό', '2026-01-01T00:00:00Z');
      await seedAudit('παλιό', '2026-01-01T00:00:00Z');
      await seedMessage('μέσα', '2026-02-15T00:00:00Z');
      await seedAudit('μέσα', '2026-02-15T00:00:00Z');
      await seedMessage('νέο', '2026-03-20T00:00:00Z');
      await seedAudit('νέο', '2026-03-20T00:00:00Z');

      const corpus = await repository.selectReplayCorpus({
        from: new Date('2026-02-01T00:00:00Z'),
        to: new Date('2026-02-28T00:00:00Z'),
        limit: 100,
      });

      expect(corpus.entries.map((entry) => entry.zohoMessageId)).toEqual([
        'μέσα',
      ]);
    });

    it('φιλτράρει με status και decisionPath του μηνύματος', async () => {
      await seedMessage('review-llm', '2026-02-01T10:00:00Z', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
      });
      await seedAudit('review-llm', '2026-02-01T10:00:00Z');
      await seedMessage('review-fallback', '2026-02-01T11:00:00Z', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'FALLBACK',
      });
      await seedAudit('review-fallback', '2026-02-01T11:00:00Z');
      await seedMessage('ticketed-llm', '2026-02-01T12:00:00Z', {
        status: 'TICKETED',
        decisionPath: 'LLM',
      });
      await seedAudit('ticketed-llm', '2026-02-01T12:00:00Z');

      const corpus = await repository.selectReplayCorpus({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        limit: 100,
      });

      expect(corpus.entries.map((entry) => entry.zohoMessageId)).toEqual([
        'review-llm',
      ]);
    });

    it('κρατά τα πιο πρόσφατα μηνύματα όταν χτυπά το limit', async () => {
      await seedMessage('παλιό', '2026-02-01T10:00:00Z');
      await seedAudit('παλιό', '2026-02-01T10:00:00Z');
      await seedMessage('μεσαίο', '2026-02-02T10:00:00Z');
      await seedAudit('μεσαίο', '2026-02-02T10:00:00Z');
      await seedMessage('νεότερο', '2026-02-03T10:00:00Z');
      await seedAudit('νεότερο', '2026-02-03T10:00:00Z');

      const corpus = await repository.selectReplayCorpus({ limit: 2 });

      expect(corpus.matched).toBe(2);
      expect(corpus.entries.map((entry) => entry.zohoMessageId)).toEqual([
        'νεότερο',
        'μεσαίο',
      ]);
    });

    it('δίνει στον executor το audit id, το usage και την τωρινή απόφαση του μηνύματος', async () => {
      await seedMessage('msg-1', '2026-02-01T10:00:00Z', {
        status: 'TICKETED',
        decisionPath: 'LLM',
      });
      await seedAudit('msg-1', '2026-02-01T10:00:00Z', {
        sentPrompt: 'το κείμενο που έφυγε',
        inputTokens: 1234,
        outputTokens: 56,
        parsedResult: { isSupportRequest: true },
      });

      const [entry] = (await repository.selectReplayCorpus({ limit: 100 }))
        .entries;

      const storedAudit = await model.collection.findOne({
        zohoMessageId: 'msg-1',
      });
      expect(entry.auditId).toBe(String(storedAudit?._id));
      expect(entry.inputTokens).toBe(1234);
      expect(entry.outputTokens).toBe(56);
      expect(entry.status).toBe('TICKETED');
      expect(entry.decisionPath).toBe('LLM');
      expect(entry.classification).toEqual({ isSupportRequest: true });
    });

    it('αγνοεί audit records χωρίς αντίστοιχο μήνυμα — τίποτα δεν κρίνεται χωρίς την παλιά απόφαση', async () => {
      await seedAudit('ορφανό', '2026-02-01T10:00:00Z');

      const corpus = await repository.selectReplayCorpus({ limit: 100 });

      expect(corpus.matched).toBe(0);
      expect(corpus.entries).toEqual([]);
    });

    it('δεν αγγίζει τίποτα: το corpus είναι καθαρή ανάγνωση', async () => {
      await seedMessage('msg-1', '2026-02-01T10:00:00Z');
      await seedAudit('msg-1', '2026-02-01T10:00:00Z');

      await repository.selectReplayCorpus({ limit: 100 });

      expect(await model.countDocuments({})).toBe(1);
      const stored = await model.collection.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.sentPrompt).toBe(record.sentPrompt);
      expect(await messages.countDocuments({})).toBe(1);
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
