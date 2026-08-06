import { Logger } from '@nestjs/common';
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
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../schemas/processed-message.schema';
import {
  ClaimInput,
  ProcessedMessageRepository,
} from './processed-message.repository';

describe('ProcessedMessageRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ProcessedMessageRepository;
  let model: Model<ProcessedMessageDocument>;

  const claimInput = (overrides: Partial<ClaimInput> = {}): ClaimInput => ({
    zohoMessageId: 'msg-1',
    folderId: 'folder-1',
    fromAddress: 'buyer@example.com',
    subject: 'Ενδιαφέρομαι για το όχημα',
    receivedTime: new Date(),
    shadowMode: false,
    ...overrides,
  });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [ProcessedMessageRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ProcessedMessageRepository);
    model = moduleRef.get<Model<ProcessedMessageDocument>>(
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
    jest.restoreAllMocks();
  });

  describe('claim', () => {
    it('επιστρέφει true και αποθηκεύει την εγγραφή με status CLAIMED την πρώτη φορά', async () => {
      const result = await repository.claim(claimInput());

      expect(result).toBe(true);
      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.status).toBe('CLAIMED');
      expect(stored?.attempts).toBe(0);
    });

    it('επιστρέφει false χωρίς exception όταν το zohoMessageId έχει ήδη πιαστεί', async () => {
      await repository.claim(claimInput());

      await expect(repository.claim(claimInput())).resolves.toBe(false);

      const count = await model.countDocuments({ zohoMessageId: 'msg-1' });
      expect(count).toBe(1);
    });

    it('ξαναπετά σφάλμα που δεν είναι duplicate key (11000)', async () => {
      jest.spyOn(model, 'create').mockRejectedValueOnce(
        Object.assign(new Error('connection refused'), {
          code: 'ECONNRESET',
        }),
      );

      await expect(repository.claim(claimInput())).rejects.toThrow(
        'connection refused',
      );
    });
  });

  describe('markStatus', () => {
    it('ενημερώνει status, decisionPath και decision του πιασμένου μηνύματος', async () => {
      await repository.claim(claimInput());

      await repository.markStatus('msg-1', {
        status: 'CLASSIFIED',
        decisionPath: 'LLM',
        decision: {
          isSupportRequest: true,
          confidence: 0.9,
          reasoning: 'δοκιμαστικό',
          category: 'hosting',
          priority: 'Normal',
          suggestedSubject: 'δοκιμαστικό θέμα',
          summary: 'δοκιμαστική περίληψη',
          containsCredentials: false,
        },
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.status).toBe('CLASSIFIED');
      expect(stored?.decisionPath).toBe('LLM');
      expect(stored?.decision).toEqual(
        expect.objectContaining({ category: 'hosting', confidence: 0.9 }),
      );
    });
  });

  /**
   * D33 — η μετάβαση status **είναι** το κλείδωμα των ενεργειών χειριστή: ένα
   * `findOneAndUpdate` με το status στη συνθήκη, που ταυτόχρονα κάνει push το
   * ίχνος. Καμία ανάγνωση πριν το γράψιμο — η ατομικότητα της Mongo είναι το
   * lock.
   */
  describe('applyOperatorAction', () => {
    const needsReview = async (): Promise<void> => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
      });
    };

    it('κάνει τη μετάβαση και γράφει το ίχνος στην ίδια πράξη', async () => {
      await needsReview();

      const updated = await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
        patch: { decisionPath: 'OPERATOR' },
      });

      expect(updated?.status).toBe('SKIPPED');
      expect(updated?.decisionPath).toBe('OPERATOR');
      expect(updated?.operatorActions).toHaveLength(1);
      expect(updated?.operatorActions?.[0]).toMatchObject({
        action: 'DISMISS',
        outcome: 'PENDING',
      });
      expect(updated?.operatorActions?.[0]?.at).toBeInstanceOf(Date);
    });

    it('γράφει τις παραμέτρους της ενέργειας όταν υπάρχουν', async () => {
      await needsReview();

      const updated = await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'TICKETED',
        action: 'APPROVE',
        params: { category: 'hosting' },
      });

      expect(updated?.operatorActions?.[0]?.params).toEqual({
        category: 'hosting',
      });
    });

    it('επιστρέφει null και δεν αγγίζει τίποτα όταν το status δεν ταιριάζει', async () => {
      await needsReview();
      await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
      });

      const second = await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
      });

      expect(second).toBeNull();
      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.status).toBe('SKIPPED');
      expect(stored?.operatorActions).toHaveLength(1);
    });

    it('επιστρέφει null για μήνυμα που δεν υπάρχει', async () => {
      const result = await repository.applyOperatorAction({
        zohoMessageId: 'anyparkto',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
      });

      expect(result).toBeNull();
    });

    it('προσθέτει γραμμή στο ίχνος, δεν το αντικαθιστά', async () => {
      await needsReview();
      await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'CLAIMED',
        action: 'RERUN',
      });
      await repository.markStatus('msg-1', { status: 'NEEDS_REVIEW' });

      const updated = await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
      });

      expect(updated?.operatorActions?.map((entry) => entry.action)).toEqual([
        'RERUN',
        'DISMISS',
      ]);
    });
  });

  describe('completeOperatorAction', () => {
    const dismissed = async (): Promise<void> => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
      });
      await repository.applyOperatorAction({
        zohoMessageId: 'msg-1',
        from: 'NEEDS_REVIEW',
        to: 'SKIPPED',
        action: 'DISMISS',
      });
    };

    it('γράφει την έκβαση της ενέργειας χωρίς να αγγίξει το status', async () => {
      await dismissed();

      await repository.completeOperatorAction('msg-1', 0, 'OK');

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.status).toBe('SKIPPED');
      expect(stored?.operatorActions?.[0]?.outcome).toBe('OK');
      expect(stored?.operatorActions?.[0]?.error).toBeUndefined();
    });

    it('γράφει και το σφάλμα όταν η ενέργεια δεν πήγε ως το τέλος', async () => {
      await dismissed();

      await repository.completeOperatorAction(
        'msg-1',
        0,
        'FAILED',
        'MOVE_FAILED',
      );

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.operatorActions?.[0]).toMatchObject({
        outcome: 'FAILED',
        error: 'MOVE_FAILED',
      });
    });
  });

  /**
   * D28 — η ιχνηλασιμότητα της τακτοποίησης ζει στη Mongo, όχι στα logs: το
   * κλειδί του κανόνα γράφεται όπως το `decision`, και **καθαρίζεται** ρητά
   * ώστε μια επανάληψη να μην κληρονομεί ό,τι έγραψε η προηγούμενη.
   */
  describe('markStatus — κλειδί κανόνα τακτοποίησης', () => {
    it('γράφει το κλειδί του κανόνα στο SKIPPED μήνυμα', async () => {
      await repository.claim(claimInput());

      await repository.markStatus('msg-1', {
        status: 'SKIPPED',
        decisionPath: 'LLM',
        skippedRuleKey: 'ads',
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.skippedRuleKey).toBe('ads');
    });

    it('σβήνει το κλειδί όταν η νέα έκβαση δεν έχει κανόνα', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', {
        status: 'SKIPPED',
        skippedRuleKey: 'ads',
      });

      await repository.markStatus('msg-1', {
        status: 'TICKETED',
        skippedRuleKey: null,
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.skippedRuleKey).toBeNull();
    });

    it('δεν προσθέτει το πεδίο σε μήνυμα που δεν πέρασε ποτέ από κανόνα', async () => {
      await repository.claim(claimInput());

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.skippedRuleKey).toBeUndefined();
    });
  });

  /**
   * D29 — ένα `TICKETED` χωρίς `deskTicketId` πρέπει να ξεχωρίζει για πάντα
   * από αποτυχία του Desk. Τα warnings μένουν στα logs, οπότε το ίχνος είναι
   * αυτό το πεδίο. Είναι **προαιρετικό**: τα υπάρχοντα documents δεν
   * αλλάζουν, και η απουσία του διαβάζεται ως «οι εγγραφές ήταν ενεργές» —
   * όπως και ήταν, αφού η ρύθμιση δεν υπήρχε καν όταν γράφτηκαν.
   */
  describe('markStatus — ίχνος των εγγραφών προς το Desk', () => {
    it('γράφει ότι οι εγγραφές ήταν κλειστές', async () => {
      await repository.claim(claimInput());

      await repository.markStatus('msg-1', {
        status: 'TICKETED',
        deskTicketId: null,
        deskWritesEnabled: false,
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.deskWritesEnabled).toBe(false);
      expect(stored?.status).toBe('TICKETED');
    });

    it('γράφει ότι οι εγγραφές ήταν ενεργές', async () => {
      await repository.claim(claimInput());

      await repository.markStatus('msg-1', {
        status: 'TICKETED',
        deskWritesEnabled: true,
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.deskWritesEnabled).toBe(true);
    });

    it('δεν προσθέτει το πεδίο σε document που δεν το είδε ποτέ', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', { status: 'TICKETED' });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.deskWritesEnabled).toBeUndefined();
    });
  });

  /**
   * Το δίχτυ του παραγωγικού σεναρίου: μια δεύτερη προσπάθεια δεν επιτρέπεται
   * να σβήσει με `SKIPPED` ένα μήνυμα που έχει ήδη σταλεί σε ανθρώπινη κρίση.
   */
  describe('markStatus — μονότονο SKIPPED', () => {
    const statusOf = async (id: string): Promise<string | undefined> =>
      (await model.findOne({ zohoMessageId: id }))?.status;

    it('γράφει SKIPPED όταν το μήνυμα είναι ακόμη CLAIMED', async () => {
      await repository.claim(claimInput());

      await expect(
        repository.markStatus('msg-1', { status: 'SKIPPED' }),
      ).resolves.toBe(true);
      await expect(statusOf('msg-1')).resolves.toBe('SKIPPED');
    });

    it('δεν γράφει SKIPPED πάνω σε μήνυμα που περιμένει ανθρώπινη κρίση', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', { status: 'NEEDS_REVIEW' });

      await expect(
        repository.markStatus('msg-1', {
          status: 'SKIPPED',
          decisionPath: 'LLM',
        }),
      ).resolves.toBe(false);
      await expect(statusOf('msg-1')).resolves.toBe('NEEDS_REVIEW');
    });

    it('αφήνει ανέπαφα τα υπόλοιπα πεδία όταν μπλοκάρει τη μετάβαση', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'FALLBACK',
        lastError: 'act:HTTP 422',
      });

      await repository.markStatus('msg-1', {
        status: 'SKIPPED',
        decisionPath: 'LLM',
        lastError: null,
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.decisionPath).toBe('FALLBACK');
      expect(stored?.lastError).toBe('act:HTTP 422');
    });

    it('επιτρέπει σε επιτυχημένη επανάληψη να γράψει TICKETED πάνω σε NEEDS_REVIEW', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', { status: 'NEEDS_REVIEW' });

      await expect(
        repository.markStatus('msg-1', {
          status: 'TICKETED',
          deskTicketId: 'ticket-99',
        }),
      ).resolves.toBe(true);
      await expect(statusOf('msg-1')).resolves.toBe('TICKETED');
    });

    it('δεν γράφει SKIPPED πάνω σε μήνυμα που έγινε ήδη ticket', async () => {
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', { status: 'TICKETED' });

      await expect(
        repository.markStatus('msg-1', { status: 'SKIPPED' }),
      ).resolves.toBe(false);
      await expect(statusOf('msg-1')).resolves.toBe('TICKETED');
    });

    it('λογάρει warn με το zohoMessageId όταν μπλοκάρει τη μετάβαση — ποτέ σιωπηλά', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await repository.claim(claimInput());
      await repository.markStatus('msg-1', { status: 'NEEDS_REVIEW' });

      await repository.markStatus('msg-1', { status: 'SKIPPED' });

      expect(warn).toHaveBeenCalled();
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('msg-1');
      expect(line).toContain('NEEDS_REVIEW');
      expect(line).toContain('SKIPPED');
    });

    it('επιστρέφει false όταν δεν υπάρχει καθόλου εγγραφή', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(
        repository.markStatus('άγνωστο', { status: 'SKIPPED' }),
      ).resolves.toBe(false);
    });
  });

  describe('markStatus — shadowMode', () => {
    it('ξαναγράφει το shadowMode που διαπίστωσε το act stage', async () => {
      await repository.claim(claimInput({ shadowMode: false }));

      await repository.markStatus('msg-1', {
        status: 'TICKETED',
        shadowMode: true,
      });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.shadowMode).toBe(true);
    });

    it('αφήνει το shadowMode ανέπαφο όταν δεν δίνεται στο patch', async () => {
      await repository.claim(claimInput({ shadowMode: true }));

      await repository.markStatus('msg-1', { status: 'SKIPPED' });

      const stored = await model.findOne({ zohoMessageId: 'msg-1' });
      expect(stored?.shadowMode).toBe(true);
    });
  });

  describe('findByMessageId', () => {
    it('επιστρέφει την εγγραφή του μηνύματος με τα στοιχεία του claim', async () => {
      await repository.claim(claimInput());

      const found = await repository.findByMessageId('msg-1');

      expect(found).toMatchObject({
        zohoMessageId: 'msg-1',
        folderId: 'folder-1',
        fromAddress: 'buyer@example.com',
        subject: 'Ενδιαφέρομαι για το όχημα',
        status: 'CLAIMED',
      });
    });

    it('επιστρέφει null όταν το μήνυμα δεν έχει πιαστεί ποτέ', async () => {
      await expect(repository.findByMessageId('άγνωστο')).resolves.toBeNull();
    });
  });

  describe('findStale', () => {
    it('επιστρέφει μόνο CLAIMED εγγραφές παλαιότερες του κατωφλίου', async () => {
      await repository.claim(claimInput({ zohoMessageId: 'stale-1' }));
      await repository.claim(claimInput({ zohoMessageId: 'fresh-1' }));

      await model.collection.updateOne(
        { zohoMessageId: 'stale-1' },
        { $set: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) } },
      );

      const threshold = new Date(Date.now() - 30 * 60 * 1000);
      const stale = await repository.findStale('CLAIMED', threshold, 10);

      expect(stale.map((m) => m.zohoMessageId)).toEqual(['stale-1']);
    });

    it('δεν επιστρέφει εγγραφές που δεν είναι πλέον CLAIMED, ακόμα κι αν είναι παλιές', async () => {
      await repository.claim(claimInput({ zohoMessageId: 'ticketed-1' }));
      await repository.markStatus('ticketed-1', { status: 'TICKETED' });
      await model.collection.updateOne(
        { zohoMessageId: 'ticketed-1' },
        { $set: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) } },
      );

      const threshold = new Date(Date.now() - 30 * 60 * 1000);
      const stale = await repository.findStale('CLAIMED', threshold, 10);

      expect(stale).toHaveLength(0);
    });

    it('σέβεται το limit', async () => {
      await repository.claim(claimInput({ zohoMessageId: 'stale-a' }));
      await repository.claim(claimInput({ zohoMessageId: 'stale-b' }));
      await model.collection.updateMany(
        { zohoMessageId: { $in: ['stale-a', 'stale-b'] } },
        { $set: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) } },
      );

      const threshold = new Date(Date.now() - 30 * 60 * 1000);
      const stale = await repository.findStale('CLAIMED', threshold, 1);

      expect(stale).toHaveLength(1);
    });
  });

  describe('incrementAttempts', () => {
    it('αυξάνει τα attempts κατά ένα και επιστρέφει τη νέα τιμή', async () => {
      await repository.claim(claimInput());

      await expect(repository.incrementAttempts('msg-1')).resolves.toBe(1);
      await expect(repository.incrementAttempts('msg-1')).resolves.toBe(2);
    });
  });

  describe('findForReport', () => {
    it('επιστρέφει μόνο μηνύματα με receivedTime εντός του δοθέντος εύρους', async () => {
      const inRange = new Date('2026-01-15T10:00:00Z');
      const outOfRange = new Date('2026-02-01T10:00:00Z');

      await repository.claim(
        claimInput({ zohoMessageId: 'in-range', receivedTime: inRange }),
      );
      await repository.claim(
        claimInput({
          zohoMessageId: 'out-of-range',
          receivedTime: outOfRange,
        }),
      );

      const report = await repository.findForReport(
        new Date('2026-01-01T00:00:00Z'),
        new Date('2026-01-31T23:59:59Z'),
      );

      expect(report.map((m) => m.zohoMessageId)).toEqual(['in-range']);
    });
  });

  describe('list (T42 — read model της λίστας)', () => {
    /** Τρία μηνύματα με ρητούς χρόνους: η σειρά δεν επιτρέπεται να είναι τύχη. */
    const seedThree = async (): Promise<void> => {
      await repository.claim(
        claimInput({
          zohoMessageId: 'old',
          receivedTime: new Date('2026-01-01T08:00:00Z'),
          subject: 'Παλιό αίτημα',
          fromAddress: 'palios@example.com',
        }),
      );
      await repository.claim(
        claimInput({
          zohoMessageId: 'middle',
          receivedTime: new Date('2026-01-02T08:00:00Z'),
          subject: 'Ενδιάμεσο αίτημα',
          fromAddress: 'mesos@example.com',
        }),
      );
      await repository.claim(
        claimInput({
          zohoMessageId: 'newest',
          receivedTime: new Date('2026-01-03T08:00:00Z'),
          subject: 'Νέο αίτημα',
          fromAddress: 'neos@example.com',
        }),
      );
    };

    it('επιστρέφει τα μηνύματα με το νεότερο receivedTime πρώτο', async () => {
      await seedThree();

      const page = await repository.list({ page: 1, pageSize: 25 });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual([
        'newest',
        'middle',
        'old',
      ]);
      expect(page.total).toBe(3);
    });

    it('κόβει τη σελίδα στο pageSize αλλά το total μετρά όλα όσα ταιριάζουν', async () => {
      await seedThree();

      const page = await repository.list({ page: 2, pageSize: 2 });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['old']);
      expect(page.total).toBe(3);
    });

    it('επιστρέφει κενή λίστα με total 0 όταν δεν υπάρχει τίποτα', async () => {
      const page = await repository.list({ page: 1, pageSize: 25 });

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it('φιλτράρει ανά status', async () => {
      await seedThree();
      await repository.markStatus('newest', { status: 'NEEDS_REVIEW' });

      const page = await repository.list({
        status: 'NEEDS_REVIEW',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['newest']);
      expect(page.total).toBe(1);
    });

    it('φιλτράρει ανά decisionPath', async () => {
      await seedThree();
      await repository.markStatus('middle', {
        status: 'TICKETED',
        decisionPath: 'LLM',
      });

      const page = await repository.list({
        decisionPath: 'LLM',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['middle']);
    });

    /** D37/T99 — το φίλτρο πατά στο decisionReason, όπως λέει το task file. */
    it('φιλτράρει ανά reason (SKIP)', async () => {
      await seedThree();
      await repository.markStatus('newest', {
        status: 'SKIPPED',
        decisionReason: 'AUTO_SUBMITTED',
      });

      const page = await repository.list({
        reason: 'AUTO_SUBMITTED',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['newest']);
    });

    it('φιλτράρει ανά reason NEEDS_REVIEW το ίδιο — δεν είναι μόνο για SKIP', async () => {
      await seedThree();
      await repository.markStatus('middle', {
        status: 'NEEDS_REVIEW',
        decisionReason: 'LOW_CONFIDENCE',
      });

      const page = await repository.list({
        reason: 'LOW_CONFIDENCE',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['middle']);
    });

    it('reason μαζί με status τέμνονται, δεν αντικαθιστά το ένα το άλλο', async () => {
      await seedThree();
      await repository.markStatus('newest', {
        status: 'SKIPPED',
        decisionReason: 'AUTO_SUBMITTED',
      });
      await repository.markStatus('old', {
        status: 'SKIPPED',
        decisionReason: 'DROP_SENDER',
      });

      const page = await repository.list({
        status: 'SKIPPED',
        reason: 'AUTO_SUBMITTED',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['newest']);
    });

    it('φιλτράρει ανά receivedTime με from και to συμπεριληπτικά', async () => {
      await seedThree();

      const page = await repository.list({
        from: new Date('2026-01-02T08:00:00Z'),
        to: new Date('2026-01-03T08:00:00Z'),
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual([
        'newest',
        'middle',
      ]);
    });

    it('βρίσκει με το q substring του subject χωρίς να κοιτά πεζά/κεφαλαία', async () => {
      await seedThree();

      const page = await repository.list({
        q: 'ΕΝΔΙΆΜΕΣΟ',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['middle']);
    });

    it('βρίσκει με το q substring του fromAddress', async () => {
      await seedThree();

      const page = await repository.list({
        q: 'neos@',
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['newest']);
    });

    /**
     * Το `q` έρχεται από τον χρήστη: αν πήγαινε αυτούσιο σε `$regex`, ένα
     * `.*` θα επέστρεφε τα πάντα και ένα `(` θα έριχνε το endpoint με
     * `BadRegex`. Και τα δύο ελέγχονται εδώ.
     */
    it('μεταχειρίζεται τους ειδικούς χαρακτήρες του q ως κείμενο, όχι ως regex', async () => {
      await repository.claim(
        claimInput({
          zohoMessageId: 'literal',
          subject: 'Τιμή 10.5 ευρώ (τελική)',
        }),
      );
      await repository.claim(
        claimInput({ zohoMessageId: 'other', subject: 'Τιμή 1085 ευρώ' }),
      );

      const dotted = await repository.list({
        q: '10.5',
        page: 1,
        pageSize: 25,
      });
      expect(dotted.items.map((item) => item.zohoMessageId)).toEqual([
        'literal',
      ]);

      const wildcard = await repository.list({
        q: '.*',
        page: 1,
        pageSize: 25,
      });
      expect(wildcard.items).toEqual([]);

      const unbalanced = await repository.list({
        q: '(τελική)',
        page: 1,
        pageSize: 25,
      });
      expect(unbalanced.items.map((item) => item.zohoMessageId)).toEqual([
        'literal',
      ]);
    });

    it('συνδυάζει τα φίλτρα με AND', async () => {
      await seedThree();
      await repository.markStatus('newest', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
      });
      await repository.markStatus('middle', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'RULE',
      });

      const page = await repository.list({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        q: 'Νέο',
        from: new Date('2026-01-03T00:00:00Z'),
        page: 1,
        pageSize: 25,
      });

      expect(page.items.map((item) => item.zohoMessageId)).toEqual(['newest']);
      expect(page.total).toBe(1);
    });
  });

  describe('countsSince (T42 — aggregation του /admin/stats)', () => {
    const seedForStats = async (): Promise<void> => {
      await repository.claim(
        claimInput({
          zohoMessageId: 'a',
          receivedTime: new Date('2026-01-10T10:00:00Z'),
          shadowMode: true,
        }),
      );
      await repository.markStatus('a', {
        status: 'TICKETED',
        decisionPath: 'LLM',
      });

      await repository.claim(
        claimInput({
          zohoMessageId: 'b',
          receivedTime: new Date('2026-01-10T11:00:00Z'),
          shadowMode: false,
        }),
      );
      await repository.markStatus('b', {
        status: 'TICKETED',
        decisionPath: 'RULE',
      });

      await repository.claim(
        claimInput({
          zohoMessageId: 'c',
          receivedTime: new Date('2026-01-10T12:00:00Z'),
          shadowMode: true,
        }),
      );
      await repository.markStatus('c', {
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
      });

      // Εκτός παραθύρου — δεν επιτρέπεται να μετρηθεί πουθενά.
      await repository.claim(
        claimInput({
          zohoMessageId: 'palio',
          receivedTime: new Date('2026-01-01T10:00:00Z'),
          shadowMode: true,
        }),
      );
    };

    it('μετρά total, ανά status, ανά decisionPath και τα shadow του παραθύρου', async () => {
      await seedForStats();

      const counts = await repository.countsSince(
        new Date('2026-01-10T00:00:00Z'),
      );

      expect(counts.total).toBe(3);
      expect(counts.byStatus).toEqual({ TICKETED: 2, NEEDS_REVIEW: 1 });
      expect(counts.byDecisionPath).toEqual({ LLM: 2, RULE: 1 });
      expect(counts.shadow).toBe(2);
    });

    it('επιστρέφει μηδενικά και κενούς χάρτες σε κενή βάση', async () => {
      const counts = await repository.countsSince(new Date('2026-01-01Z'));

      expect(counts).toEqual({
        total: 0,
        byStatus: {},
        byDecisionPath: {},
        shadow: 0,
      });
    });

    it('δεν μετρά σε κανένα decisionPath τα μηνύματα χωρίς απόφαση', async () => {
      await repository.claim(
        claimInput({
          zohoMessageId: 'aklirwto',
          receivedTime: new Date('2026-01-10T10:00:00Z'),
        }),
      );

      const counts = await repository.countsSince(
        new Date('2026-01-10T00:00:00Z'),
      );

      expect(counts.total).toBe(1);
      expect(counts.byDecisionPath).toEqual({});
    });
  });
});
