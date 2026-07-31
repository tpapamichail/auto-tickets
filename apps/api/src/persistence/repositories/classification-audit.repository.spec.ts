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

  it('δεν εκθέτει καμία μέθοδο update/delete πάνω σε υπάρχουσα εγγραφή', () => {
    const exposed = repository as unknown as Record<string, unknown>;
    expect(exposed.update).toBeUndefined();
    expect(exposed.updateOne).toBeUndefined();
    expect(exposed.delete).toBeUndefined();
    expect(exposed.deleteOne).toBeUndefined();
    expect(exposed.remove).toBeUndefined();
  });
});
