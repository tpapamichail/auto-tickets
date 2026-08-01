import { Logger } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, Model } from 'mongoose';
import type { ReplayRunStatus } from '@auto-tickets/shared';

import { PersistenceModule } from '../persistence/persistence.module';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import {
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../persistence/schemas/processed-message.schema';
import {
  ReplayRun,
  ReplayRunDocument,
} from '../persistence/schemas/replay-run.schema';
import {
  REPLAY_PENDING_STALE_MS,
  REPLAY_RUNNING_STALE_MS,
  ReplayReaperService,
} from './replay-reaper.service';

const run = {
  filters: { limit: 500 },
  candidateConfig: {
    model: 'candidate/model',
    temperature: 0,
    llmSupportConfidenceThreshold: 0.75,
    llmNotSupportConfidenceThreshold: 0.85,
    llmDepartmentConfidenceThreshold: 0.7,
    llmSkippedRuleConfidenceThreshold: 0.7,
    zohoDeskDepartments: [],
    zohoMailSkippedRules: [],
    zohoDeskPriorities: [],
  },
  promptVersion: 'v5',
  settingsVersion: 11,
};

const minutesAgo = (minutes: number): Date =>
  new Date(Date.now() - minutes * 60_000);

describe('ReplayReaperService (D35, T92 — integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let service: ReplayReaperService;
  let runs: ReplayRunRepository;
  let messages: ProcessedMessageRepository;
  let model: Model<ReplayRunDocument>;
  let messageModel: Model<ProcessedMessageDocument>;

  /** Ένα run σε δεδομένη κατάσταση, με το heartbeat του γυρισμένο πίσω. */
  const runWith = async (
    status: ReplayRunStatus,
    updatedAt: Date,
  ): Promise<string> => {
    const created = await model.create({ ...run, status });
    await model.collection.updateOne(
      { _id: created._id },
      { $set: { updatedAt } },
    );
    return String(created._id);
  };

  const statusOf = async (id: string): Promise<string | undefined> =>
    (await model.findById(id).lean().exec())?.status;

  const errorOf = async (id: string): Promise<string | undefined> =>
    (await model.findById(id).lean().exec())?.error;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      providers: [ReplayReaperService],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    service = moduleRef.get(ReplayReaperService);
    runs = moduleRef.get(ReplayRunRepository);
    messages = moduleRef.get(ProcessedMessageRepository);
    model = moduleRef.get<Model<ReplayRunDocument>>(
      getModelToken(ReplayRun.name),
    );
    messageModel = moduleRef.get<Model<ProcessedMessageDocument>>(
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
    await messageModel.deleteMany({});
    jest.restoreAllMocks();
  });

  describe('RUNNING χωρίς πρόοδο — ο worker πέθανε στη μέση', () => {
    it('κλείνει σε FAILED ένα run πέρα από το κατώφλι', async () => {
      const id = await runWith('RUNNING', minutesAgo(60));

      await service.reapStaleRuns();

      expect(await statusOf(id)).toBe('FAILED');
      expect(await errorOf(id)).toEqual(expect.stringContaining('RUNNING'));
      expect(await errorOf(id)).toEqual(expect.stringContaining('πρόοδο'));
    });

    it('δεν αγγίζει run που έδειξε πρόοδο μέσα στο κατώφλι', async () => {
      const id = await runWith('RUNNING', new Date());

      await service.reapStaleRuns();

      expect(await statusOf(id)).toBe('RUNNING');
      expect(await errorOf(id)).toBeUndefined();
    });

    it('λογγάρει warn με το id και το πόση ώρα ήταν χωρίς πρόοδο', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const id = await runWith('RUNNING', minutesAgo(42));

      await service.reapStaleRuns();

      const logged = warn.mock.calls.map((call) => String(call[0]));
      expect(logged.some((line) => line.includes(id))).toBe(true);
      expect(logged.some((line) => line.includes('42'))).toBe(true);
    });
  });

  describe('PENDING που δεν ξεκίνησε ποτέ — το job χάθηκε από την ουρά', () => {
    it('κλείνει σε FAILED με δική του, διακριτή αιτία', async () => {
      const running = await runWith('RUNNING', minutesAgo(60));
      const pending = await runWith('PENDING', minutesAgo(60));

      await service.reapStaleRuns();

      expect(await statusOf(pending)).toBe('FAILED');
      expect(await errorOf(pending)).toEqual(
        expect.stringContaining('PENDING'),
      );
      expect(await errorOf(pending)).not.toBe(await errorOf(running));
    });

    it('δεν αγγίζει PENDING run που μόλις μπήκε στην ουρά', async () => {
      const id = await runWith('PENDING', new Date());

      await service.reapStaleRuns();

      expect(await statusOf(id)).toBe('PENDING');
    });

    /**
     * Δύο σταθερές, όχι μία: ένα PENDING run δεν κάνει καμία δουλειά που θα
     * μπορούσε να αργήσει, άρα λήγει νωρίτερα από ένα RUNNING.
     */
    it('τα δύο κατώφλια είναι διακριτά — PENDING λήγει πριν το RUNNING', async () => {
      expect(REPLAY_PENDING_STALE_MS).toBeLessThan(REPLAY_RUNNING_STALE_MS);

      const between =
        (REPLAY_PENDING_STALE_MS + REPLAY_RUNNING_STALE_MS) / 2 / 60_000;
      const pending = await runWith('PENDING', minutesAgo(between));
      const running = await runWith('RUNNING', minutesAgo(between));

      await service.reapStaleRuns();

      expect(await statusOf(pending)).toBe('FAILED');
      expect(await statusOf(running)).toBe('RUNNING');
    });
  });

  describe('τελειωμένα runs δεν ξαναγράφονται ποτέ', () => {
    it.each(['DONE', 'FAILED'] as const)(
      'δεν αγγίζει run σε %s, όσο παλιό κι αν είναι',
      async (status) => {
        const id = await runWith(status, minutesAgo(60 * 24));

        await service.reapStaleRuns();

        expect(await statusOf(id)).toBe(status);
        expect(await errorOf(id)).toBeUndefined();
      },
    );
  });

  /**
   * Η υπόσχεση του D35: ένα κολλημένο run πάγωνε **κάθε** επόμενο πείραμα,
   * επειδή το `POST /admin/replay` απαντά `409` όσο υπάρχει ενεργό run (T89).
   */
  it('μετά τον θερισμό δεν υπάρχει ενεργό run — το replay lab ξεμπλοκάρει', async () => {
    await runWith('RUNNING', minutesAgo(60));
    expect(await runs.findActive()).not.toBeNull();

    await service.reapStaleRuns();

    expect(await runs.findActive()).toBeNull();
  });

  /**
   * Άλλος reaper, άλλο domain (D9 vs D35): ο claim reaper ζει στο ingestion
   * και δουλεύει πάνω στα `processed_messages`. Τα δύο δεν μπερδεύονται.
   */
  it('δεν αγγίζει ποτέ τα processed_messages', async () => {
    await messages.claim({
      zohoMessageId: 'msg-1',
      folderId: 'folder-1',
      fromAddress: 'buyer@example.com',
      subject: 'Ενδιαφέρομαι για το όχημα',
      receivedTime: new Date(),
      shadowMode: false,
    });
    await messageModel.collection.updateOne(
      { zohoMessageId: 'msg-1' },
      { $set: { updatedAt: minutesAgo(60 * 24) } },
    );
    await runWith('RUNNING', minutesAgo(60));

    await service.reapStaleRuns();

    const stored = await messageModel.findOne({ zohoMessageId: 'msg-1' });
    expect(stored?.status).toBe('CLAIMED');
    expect(stored?.attempts).toBe(0);
    // `null` όπως το γράφει το `claim()` — κανένα σφάλμα δεν καταγράφηκε.
    expect(stored?.lastError ?? null).toBeNull();
  });

  it('θερίζει όλα τα κολλημένα runs ενός κύκλου, όχι μόνο το πρώτο', async () => {
    const first = await runWith('RUNNING', minutesAgo(60));
    const second = await runWith('RUNNING', minutesAgo(90));

    await service.reapStaleRuns();

    expect(await statusOf(first)).toBe('FAILED');
    expect(await statusOf(second)).toBe('FAILED');
  });
});
