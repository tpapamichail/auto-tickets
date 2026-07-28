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
    zohoThreadId: 'thread-1',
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
        zohoThreadId: 'thread-1',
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
});
