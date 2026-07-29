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
          useValue: { add: queueAddMock },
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
});
