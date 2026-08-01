import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import { ReplayRun, ReplayRunDocument } from '../schemas/replay-run.schema';
import {
  CreateReplayRunInput,
  ReplayRunRepository,
} from './replay-run.repository';

describe('ReplayRunRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ReplayRunRepository;
  let model: Model<ReplayRunDocument>;

  const input: CreateReplayRunInput = {
    filters: {
      from: new Date('2026-01-01T00:00:00Z'),
      to: new Date('2026-01-31T00:00:00Z'),
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
      limit: 100,
    },
    candidateConfig: {
      model: 'candidate/model-v2',
      temperature: 0.2,
      llmSupportConfidenceThreshold: 0.75,
      llmNotSupportConfidenceThreshold: 0.8,
      llmDepartmentConfidenceThreshold: 0.7,
      llmSkippedRuleConfidenceThreshold: 0.6,
      zohoDeskDepartments: [],
      zohoMailSkippedRules: [],
      zohoDeskPriorities: [],
    },
    promptVersion: 'v2',
    settingsVersion: 7,
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [ReplayRunRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ReplayRunRepository);
    model = moduleRef.get<Model<ReplayRunDocument>>(
      getModelToken(ReplayRun.name),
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

  describe('create', () => {
    it('δημιουργεί ένα run PENDING με τα φίλτρα και το επιλυμένο candidate config', async () => {
      const created = await repository.create(input);

      expect(created.status).toBe('PENDING');
      expect(created.filters.limit).toBe(100);
      expect(created.candidateConfig.model).toBe('candidate/model-v2');
      expect(created.promptVersion).toBe('v2');
      expect(created.settingsVersion).toBe(7);
    });

    it('αρχικοποιεί τους μετρητές στο μηδέν', async () => {
      const created = await repository.create(input);

      const stored = await model.collection.findOne({ _id: created._id });
      expect(stored?.counters).toEqual({
        matched: 0,
        eligible: 0,
        ineligible: 0,
        processed: 0,
        changed: 0,
        failed: 0,
      });
    });
  });

  describe('μεταβάσεις status', () => {
    it('PENDING → RUNNING → DONE περνάει', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await expect(repository.markRunning(id)).resolves.toBe(true);
      await expect(repository.markDone(id)).resolves.toBe(true);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('DONE');
    });

    it('PENDING → RUNNING → FAILED γράφει και το error', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await repository.markRunning(id);
      await expect(
        repository.markFailed(id, 'το candidate μοντέλο δεν απάντησε'),
      ).resolves.toBe(true);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('FAILED');
      expect(stored?.error).toBe('το candidate μοντέλο δεν απάντησε');
    });

    it('ένα run δεν τρέχει δύο φορές: δεύτερο markRunning σε ήδη RUNNING απορρίπτεται', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await expect(repository.markRunning(id)).resolves.toBe(true);
      await expect(repository.markRunning(id)).resolves.toBe(false);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('RUNNING');
    });

    it('markDone σε PENDING (χωρίς να έχει τρέξει markRunning) απορρίπτεται', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await expect(repository.markDone(id)).resolves.toBe(false);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('PENDING');
    });
  });

  describe('incrementCounters', () => {
    it('αυξάνει ατομικά μόνο τα κλειδιά που δόθηκαν', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await repository.incrementCounters(id, { matched: 10, eligible: 8 });
      await repository.incrementCounters(id, { processed: 1, changed: 1 });

      const stored = await model.findById(id).lean().exec();
      expect(stored?.counters).toEqual({
        matched: 10,
        eligible: 8,
        ineligible: 0,
        processed: 1,
        changed: 1,
        failed: 0,
      });
    });

    it('συσσωρεύει σε επαναλαμβανόμενες κλήσεις (ατομικό $inc, όχι overwrite)', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await repository.incrementCounters(id, { processed: 1 });
      await repository.incrementCounters(id, { processed: 1 });
      await repository.incrementCounters(id, { processed: 1 });

      const stored = await model.findById(id).lean().exec();
      expect(stored?.counters.processed).toBe(3);
    });
  });

  describe('findById', () => {
    it('επιστρέφει null όταν δεν υπάρχει τέτοιο run', async () => {
      await expect(
        repository.findById('507f1f77bcf86cd799439011'),
      ).resolves.toBeNull();
    });

    it('επιστρέφει το run αποθηκευμένο', async () => {
      const created = await repository.create(input);

      const found = await repository.findById(String(created._id));
      expect(found?.promptVersion).toBe('v2');
    });
  });

  /**
   * T87 — «ένα πείραμα τη φορά»: το concurrency 1 της ουράς σειριοποιεί, δεν
   * εμποδίζει τη στοίβαξη. Η ερώτηση «τρέχει ήδη κάτι;» γίνεται το `409` του
   * T89.
   */
  describe('findActive', () => {
    it('επιστρέφει null όταν δεν τρέχει κανένα run', async () => {
      await model.create({ ...input, status: 'DONE' });
      await model.create({ ...input, status: 'FAILED' });

      await expect(repository.findActive()).resolves.toBeNull();
    });

    it('βρίσκει ένα PENDING run', async () => {
      const created = await repository.create(input);

      const active = await repository.findActive();

      expect(active?.status).toBe('PENDING');
      expect(String(active?._id)).toBe(String(created._id));
    });

    it('βρίσκει ένα RUNNING run', async () => {
      const created = await repository.create(input);
      await repository.markRunning(String(created._id));

      const active = await repository.findActive();

      expect(active?.status).toBe('RUNNING');
      expect(String(active?._id)).toBe(String(created._id));
    });

    it('επιστρέφει το νεότερο όταν —παρά το συμβόλαιο— υπάρχουν δύο ενεργά', async () => {
      await model.create({
        ...input,
        status: 'PENDING',
        createdAt: new Date('2026-01-01T10:00:00Z'),
      });
      await model.create({
        ...input,
        status: 'RUNNING',
        createdAt: new Date('2026-01-01T12:00:00Z'),
      });

      const active = await repository.findActive();

      expect(active?.status).toBe('RUNNING');
    });

    it('δεν αλλάζει τίποτα — είναι καθαρή ανάγνωση', async () => {
      const created = await repository.create(input);

      await repository.findActive();

      const stored = await model.findById(String(created._id)).lean().exec();
      expect(stored?.status).toBe('PENDING');
    });
  });

  describe('list', () => {
    it('επιστρέφει τα runs φθίνουσα κατά createdAt, με το σύνολο', async () => {
      await model.create({
        ...input,
        candidateConfig: input.candidateConfig,
        status: 'DONE',
        createdAt: new Date('2026-01-01T10:00:00Z'),
      });
      await model.create({
        ...input,
        candidateConfig: input.candidateConfig,
        status: 'DONE',
        createdAt: new Date('2026-01-01T12:00:00Z'),
      });
      await model.create({
        ...input,
        candidateConfig: input.candidateConfig,
        status: 'DONE',
        createdAt: new Date('2026-01-01T11:00:00Z'),
      });

      const page = await repository.list(1, 2);

      expect(page.total).toBe(3);
      expect(page.items).toHaveLength(2);
      expect(page.items[0].createdAt).toEqual(new Date('2026-01-01T12:00:00Z'));
      expect(page.items[1].createdAt).toEqual(new Date('2026-01-01T11:00:00Z'));
    });
  });
});
