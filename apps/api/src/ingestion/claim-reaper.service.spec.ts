import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence/persistence.module';
import {
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../persistence/schemas/processed-message.schema';
import {
  ClaimInput,
  ProcessedMessageRepository,
} from '../persistence/repositories/processed-message.repository';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { TRIAGE_QUEUE, TRIAGE_QUEUE_NAME } from '../queue/queue.constants';
import { ClaimReaperService } from './claim-reaper.service';

const STALE_MINUTES = 15;
const CLAIM_REAPER_MAX_ATTEMPTS = 5;

describe('ClaimReaperService (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ProcessedMessageRepository;
  let model: Model<ProcessedMessageDocument>;
  let service: ClaimReaperService;
  let queueAddMock: jest.Mock;
  let queueGetJobStateMock: jest.Mock;

  const claimInput = (overrides: Partial<ClaimInput> = {}): ClaimInput => ({
    zohoMessageId: 'msg-1',
    folderId: 'folder-1',
    fromAddress: 'buyer@example.com',
    subject: 'Ενδιαφέρομαι για το όχημα',
    receivedTime: new Date(),
    shadowMode: false,
    ...overrides,
  });

  const setUpdatedAt = async (zohoMessageId: string, updatedAt: Date) => {
    await model.collection.updateOne(
      { zohoMessageId },
      { $set: { updatedAt } },
    );
  };

  const staleDate = () => new Date(Date.now() - 60 * 60 * 1000); // 1h πριν
  const freshDate = () => new Date(); // τώρα, μέσα στο κατώφλι

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    queueAddMock = jest.fn();
    // Εξ ορισμού: κανένα job στην ουρά για κανένα μήνυμα — 'unknown' είναι η
    // απάντηση του BullMQ όταν το jobId δεν υπάρχει καθόλου. Έτσι τα
    // υπάρχοντα tests (χωρίς job ζωντανό) βλέπουν την ίδια συμπεριφορά με πριν.
    queueGetJobStateMock = jest.fn().mockResolvedValue('unknown');

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [
        ClaimReaperService,
        {
          provide: SettingsService,
          useValue: {
            snapshot: (): Promise<SettingsSnapshot> =>
              Promise.resolve({
                claimReaperStaleMinutes: STALE_MINUTES,
                claimReaperMaxAttempts: CLAIM_REAPER_MAX_ATTEMPTS,
              } as unknown as SettingsSnapshot),
          },
        },
        {
          provide: TRIAGE_QUEUE,
          useValue: { add: queueAddMock, getJobState: queueGetJobStateMock },
        },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ProcessedMessageRepository);
    model = moduleRef.get<Model<ProcessedMessageDocument>>(
      getModelToken(ProcessedMessage.name),
    );
    service = moduleRef.get(ClaimReaperService);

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
    queueAddMock.mockClear();
    queueGetJobStateMock.mockReset().mockResolvedValue('unknown');
    jest.restoreAllMocks();
  });

  it('ξανα-μπάζει στην ουρά μια CLAIMED εγγραφή παλαιότερη του κατωφλίου', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'stale-1' }));
    await setUpdatedAt('stale-1', staleDate());

    await service.reapStaleClaims();

    expect(queueAddMock).toHaveBeenCalledWith(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'stale-1' },
      // Ίδιο prefix με τον poller — αλλιώς το dedup του BullMQ δεν ταιριάζει
      // και ο reaper φτιάχνει δεύτερο job για μήνυμα που ήδη τρέχει.
      { jobId: 'mail-stale-1' },
    );

    const stored = await model.findOne({ zohoMessageId: 'stale-1' });
    expect(stored?.status).toBe('CLAIMED');
    expect(stored?.attempts).toBe(1);
  });

  it('δεν αγγίζει μια CLAIMED εγγραφή νεότερη του κατωφλίου', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'fresh-1' }));
    await setUpdatedAt('fresh-1', freshDate());

    await service.reapStaleClaims();

    expect(queueAddMock).not.toHaveBeenCalled();

    const stored = await model.findOne({ zohoMessageId: 'fresh-1' });
    expect(stored?.attempts).toBe(0);
    expect(stored?.status).toBe('CLAIMED');
  });

  it.each(['TICKETED', 'SKIPPED'] as const)(
    'δεν αγγίζει εγγραφή σε status %s ακόμα κι αν είναι παλιά',
    async (status) => {
      await repository.claim(claimInput({ zohoMessageId: `other-${status}` }));
      await repository.markStatus(`other-${status}`, { status });
      await setUpdatedAt(`other-${status}`, staleDate());

      await service.reapStaleClaims();

      expect(queueAddMock).not.toHaveBeenCalled();

      const stored = await model.findOne({ zohoMessageId: `other-${status}` });
      expect(stored?.status).toBe(status);
      expect(stored?.attempts).toBe(0);
    },
  );

  it('χαρακτηρίζει FAILED (όχι ατέρμονο loop) μια εγγραφή μετά από υπέρβαση του ορίου προσπαθειών', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'flaky-1' }));

    // Ανεβάζουμε το attempts στο όριο πριν το τελευταίο πέρασμα του reaper.
    for (let i = 0; i < CLAIM_REAPER_MAX_ATTEMPTS; i += 1) {
      await repository.incrementAttempts('flaky-1');
    }
    await setUpdatedAt('flaky-1', staleDate());

    await service.reapStaleClaims();

    expect(queueAddMock).not.toHaveBeenCalled();

    const stored = await model.findOne({ zohoMessageId: 'flaky-1' });
    expect(stored?.status).toBe('FAILED');
    expect(stored?.attempts).toBe(CLAIM_REAPER_MAX_ATTEMPTS + 1);
    expect(stored?.lastError).toEqual(expect.stringContaining('claim-reaper'));
  });

  it('η αποτυχία σε ένα record δεν σταματά την ανάκτηση των υπόλοιπων', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'broken-1' }));
    await setUpdatedAt('broken-1', staleDate());
    await repository.claim(claimInput({ zohoMessageId: 'ok-1' }));
    await setUpdatedAt('ok-1', staleDate());

    queueAddMock.mockImplementationOnce(() => {
      throw new Error('Redis unreachable');
    });

    await expect(service.reapStaleClaims()).resolves.toBeUndefined();

    // 'broken-1' σκάει στο queue.add αλλά incrementAttempts έχει ήδη τρέξει.
    const broken = await model.findOne({ zohoMessageId: 'broken-1' });
    expect(broken?.attempts).toBe(1);
    expect(broken?.status).toBe('CLAIMED');

    // 'ok-1' πρέπει να ανακτηθεί κανονικά παρά το σφάλμα στο πρώτο record.
    expect(queueAddMock).toHaveBeenCalledWith(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'ok-1' },
      { jobId: 'mail-ok-1' },
    );
    const ok = await model.findOne({ zohoMessageId: 'ok-1' });
    expect(ok?.attempts).toBe(1);
  });

  // ── T94 / D36: ο reaper ρωτά την ουρά πριν θερίσει ──────────────────

  it.each(['active', 'waiting', 'delayed'] as const)(
    'δεν αγγίζει claim με job σε κατάσταση %s στην ουρά — καμία αύξηση attempts, κανένα queue.add, κανένα FAILED',
    async (jobState) => {
      await repository.claim(claimInput({ zohoMessageId: `live-${jobState}` }));
      await setUpdatedAt(`live-${jobState}`, staleDate());
      queueGetJobStateMock.mockResolvedValueOnce(jobState);

      await service.reapStaleClaims();

      expect(queueGetJobStateMock).toHaveBeenCalledWith(
        `mail-live-${jobState}`,
      );
      expect(queueAddMock).not.toHaveBeenCalled();

      const stored = await model.findOne({ zohoMessageId: `live-${jobState}` });
      expect(stored?.status).toBe('CLAIMED');
      expect(stored?.attempts).toBe(0);
    },
  );

  it('claim stale χωρίς job στην ουρά διατηρεί τη σημερινή συμπεριφορά (attempts++ και ξανα-enqueue)', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'no-job-1' }));
    await setUpdatedAt('no-job-1', staleDate());
    queueGetJobStateMock.mockResolvedValueOnce('unknown');

    await service.reapStaleClaims();

    expect(queueAddMock).toHaveBeenCalledWith(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'no-job-1' },
      { jobId: 'mail-no-job-1' },
    );
    const stored = await model.findOne({ zohoMessageId: 'no-job-1' });
    expect(stored?.status).toBe('CLAIMED');
    expect(stored?.attempts).toBe(1);
  });

  it('όταν η ερώτηση στην ουρά πετάει, δεν αυξάνει attempts ούτε κάνει FAILED, log error, και τα υπόλοιπα του batch συνεχίζουν', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'queue-error-1' }));
    await setUpdatedAt('queue-error-1', staleDate());
    await repository.claim(claimInput({ zohoMessageId: 'queue-ok-1' }));
    await setUpdatedAt('queue-ok-1', staleDate());

    queueGetJobStateMock.mockImplementation((jobId: string) => {
      if (jobId === 'mail-queue-error-1') {
        return Promise.reject(new Error('Redis unreachable'));
      }
      return Promise.resolve('unknown');
    });
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.reapStaleClaims()).resolves.toBeUndefined();

    const broken = await model.findOne({ zohoMessageId: 'queue-error-1' });
    expect(broken?.status).toBe('CLAIMED');
    expect(broken?.attempts).toBe(0);
    expect(errorSpy).toHaveBeenCalled();

    const ok = await model.findOne({ zohoMessageId: 'queue-ok-1' });
    expect(ok?.attempts).toBe(1);
    expect(queueAddMock).toHaveBeenCalledWith(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: 'queue-ok-1' },
      { jobId: 'mail-queue-ok-1' },
    );
  });

  it('το log line του κύκλου ξεχωρίζει βρεθέντα, ξανα-μπασμένα και ζωντανά-προσπερασμένα', async () => {
    await repository.claim(claimInput({ zohoMessageId: 'log-reap-1' }));
    await setUpdatedAt('log-reap-1', staleDate());
    await repository.claim(claimInput({ zohoMessageId: 'log-live-1' }));
    await setUpdatedAt('log-live-1', staleDate());

    queueGetJobStateMock.mockImplementation((jobId: string) =>
      Promise.resolve(jobId === 'mail-log-live-1' ? 'active' : 'unknown'),
    );
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();

    await service.reapStaleClaims();

    const summary = logSpy.mock.calls
      .map((args) => String(args[0]))
      .find((msg) => msg.includes('Claim reaper'));

    expect(summary).toBeDefined();
    expect(summary).toEqual(expect.stringContaining('βρέθηκαν 2'));
    expect(summary).toEqual(expect.stringContaining('ξανα-μπήκαν 1'));
    expect(summary).toEqual(expect.stringContaining('ζωντανά 1'));
  });

  it('regression (D36): claim με updatedAt δύο ωρών και ενεργό job δεν φτάνει ποτέ σε FAILED, όσους κύκλους reaper κι αν τρέξεις', async () => {
    const zohoMessageId = 'd36-1785611782002141700';
    await repository.claim(claimInput({ zohoMessageId }));
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await setUpdatedAt(zohoMessageId, twoHoursAgo);

    // Το job τρέχει ακόμη — π.χ. μια αργή κλήση στον πάροχο πίσω από darkwake
    // sleep, όπως στο περιστατικό.
    queueGetJobStateMock.mockResolvedValue('active');

    for (let cycle = 0; cycle < 6; cycle += 1) {
      await service.reapStaleClaims();
    }

    expect(queueAddMock).not.toHaveBeenCalled();
    const stored = await model.findOne({ zohoMessageId });
    expect(stored?.status).toBe('CLAIMED');
    expect(stored?.attempts).toBe(0);
  });
});
