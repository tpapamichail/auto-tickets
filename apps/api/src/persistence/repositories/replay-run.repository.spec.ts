import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { ReplayRunStatus } from '@auto-tickets/shared';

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

  /** Ένα run σε δεδομένη κατάσταση, με το heartbeat του γυρισμένο πίσω. */
  const runWith = async (
    status: ReplayRunStatus,
    updatedAt: Date,
  ): Promise<string> => {
    const created = await model.create({ ...input, status });
    await model.collection.updateOne(
      { _id: created._id },
      { $set: { updatedAt } },
    );
    return String(created._id);
  };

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

  /**
   * T92/D35 — ο reaper στέκεται πάνω σε **αυτή** την υπόθεση: το `replay_runs`
   * έχει `timestamps: true` και το `$inc` των μετρητών περνά από `updateOne`,
   * άρα το `updatedAt` προχωρά όσο προχωρά το run. Αν το Mongoose έπαυε να
   * εφαρμόζει timestamps στα `updateOne`, ο reaper θα θέριζε ζωντανά runs —
   * γι' αυτό η υπόθεση είναι test, όχι σχόλιο.
   */
  describe('το updatedAt είναι το heartbeat του run', () => {
    it('το incrementCounters ανεβάζει το updatedAt', async () => {
      const created = await repository.create(input);
      const id = String(created._id);
      const before = new Date('2026-01-01T10:00:00Z');
      await model.collection.updateOne(
        { _id: created._id },
        { $set: { updatedAt: before } },
      );

      await repository.incrementCounters(id, { processed: 1 });

      const stored = await model.findById(id).lean().exec();
      expect(stored?.updatedAt?.getTime()).toBeGreaterThan(before.getTime());
    });
  });

  /**
   * T92/D35 — «ένα run χωρίς πρόοδο είναι νεκρό». Δύο καταστάσεις με
   * διαφορετικό σκεπτικό: `RUNNING` (ο worker πέθανε στη μέση) και `PENDING`
   * (το job χάθηκε από το Redis).
   */
  describe('findStale', () => {
    const staleAt = new Date('2026-01-01T10:00:00Z');
    const threshold = new Date('2026-01-01T11:00:00Z');

    it('βρίσκει RUNNING run που δεν έδειξε πρόοδο πριν το κατώφλι', async () => {
      const id = await runWith('RUNNING', staleAt);

      const stale = await repository.findStale('RUNNING', threshold, 10);

      expect(stale).toHaveLength(1);
      expect(String(stale[0]._id)).toBe(id);
      expect(stale[0].updatedAt).toEqual(staleAt);
    });

    it('δεν βρίσκει RUNNING run που έδειξε πρόοδο μέσα στο κατώφλι', async () => {
      // Νεότερο από το σημείο αποκοπής: πρόοδος μέσα στην προθεσμία.
      await runWith('RUNNING', new Date('2026-01-01T11:30:00Z'));

      await expect(
        repository.findStale('RUNNING', threshold, 10),
      ).resolves.toEqual([]);
    });

    it('βρίσκει PENDING run που δεν ξεκίνησε ποτέ', async () => {
      const id = await runWith('PENDING', staleAt);

      const stale = await repository.findStale('PENDING', threshold, 10);

      expect(stale.map((run) => String(run._id))).toEqual([id]);
    });

    it('δεν ανακατεύει τις δύο καταστάσεις — κάθε ερώτημα βλέπει μόνο τη δική του', async () => {
      await runWith('PENDING', staleAt);

      await expect(
        repository.findStale('RUNNING', threshold, 10),
      ).resolves.toEqual([]);
    });

    it.each(['DONE', 'FAILED'] as const)(
      'δεν βρίσκει ποτέ τελειωμένο run σε %s, όσο παλιό κι αν είναι',
      async (status) => {
        await runWith(status, staleAt);

        await expect(
          repository.findStale('RUNNING', threshold, 10),
        ).resolves.toEqual([]);
        await expect(
          repository.findStale('PENDING', threshold, 10),
        ).resolves.toEqual([]);
      },
    );

    it('σέβεται το όριο πλήθους', async () => {
      await runWith('RUNNING', staleAt);
      await runWith('RUNNING', staleAt);
      await runWith('RUNNING', staleAt);

      await expect(
        repository.findStale('RUNNING', threshold, 2),
      ).resolves.toHaveLength(2);
    });
  });

  describe('failStale', () => {
    const staleAt = new Date('2026-01-01T10:00:00Z');
    const threshold = new Date('2026-01-01T11:00:00Z');

    it('κλείνει ένα κολλημένο RUNNING run σε FAILED με την αιτία του', async () => {
      const id = await runWith('RUNNING', staleAt);

      await expect(
        repository.failStale(id, 'RUNNING', threshold, 'ο worker πέθανε'),
      ).resolves.toBe(true);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('FAILED');
      expect(stored?.error).toBe('ο worker πέθανε');
    });

    it('κλείνει ένα PENDING run που δεν ξεκίνησε ποτέ', async () => {
      const id = await runWith('PENDING', staleAt);

      await expect(
        repository.failStale(id, 'PENDING', threshold, 'το job χάθηκε'),
      ).resolves.toBe(true);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('FAILED');
    });

    /**
     * Η προθεσμία ξαναελέγχεται **μέσα** στο update: ανάμεσα στο ερώτημα και
     * στη μετάβαση ο worker μπορεί να ξύπνησε και να έγραψε μετρητή.
     */
    it('δεν σκοτώνει run που έδειξε πρόοδο ανάμεσα στο ερώτημα και τη μετάβαση', async () => {
      const id = await runWith('RUNNING', staleAt);
      await repository.incrementCounters(id, { processed: 1 });

      await expect(
        repository.failStale(id, 'RUNNING', threshold, 'ο worker πέθανε'),
      ).resolves.toBe(false);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('RUNNING');
    });

    it('δεν πατά πάνω σε ζωντανή μετάβαση: run που πρόλαβε να γίνει DONE μένει DONE', async () => {
      const id = await runWith('RUNNING', staleAt);
      await model.collection.updateOne(
        { _id: (await model.findById(id).lean().exec())?._id },
        { $set: { status: 'DONE', updatedAt: staleAt } },
      );

      await expect(
        repository.failStale(id, 'RUNNING', threshold, 'ο worker πέθανε'),
      ).resolves.toBe(false);

      const stored = await model.findById(id).lean().exec();
      expect(stored?.status).toBe('DONE');
      expect(stored?.error).toBeUndefined();
    });

    /**
     * Η υπόσχεση του D35, μετρημένη: το `409` του T89 ρωτά το `findActive`.
     * Μετά τον θερισμό δεν υπάρχει ενεργό run, άρα το επόμενο πείραμα ξεκινά.
     */
    it('μετά τον θερισμό δεν υπάρχει ενεργό run — το επόμενο create ξεμπλοκάρει', async () => {
      const id = await runWith('RUNNING', staleAt);
      expect(await repository.findActive()).not.toBeNull();

      await repository.failStale(id, 'RUNNING', threshold, 'ο worker πέθανε');

      await expect(repository.findActive()).resolves.toBeNull();
    });
  });

  /** T92 — ο έλεγχος εγκατάλειψης του processor, χωρίς να διαβάσει όλο το run. */
  describe('findStatus', () => {
    it('επιστρέφει την τρέχουσα κατάσταση του run', async () => {
      const created = await repository.create(input);
      const id = String(created._id);

      await expect(repository.findStatus(id)).resolves.toBe('PENDING');
      await repository.markRunning(id);
      await expect(repository.findStatus(id)).resolves.toBe('RUNNING');
    });

    it('επιστρέφει null όταν το run δεν υπάρχει πια', async () => {
      await expect(
        repository.findStatus('507f1f77bcf86cd799439011'),
      ).resolves.toBeNull();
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
