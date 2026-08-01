import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Job } from 'bullmq';
import type { ReplayRunStatus } from '@auto-tickets/shared';

import { AppConfigService } from '../config/app-config.service';
import { ConfigModule } from '../config/config.module';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import type {
  ReplayCorpus,
  ReplayCorpusEntry,
} from '../persistence/repositories/classification-audit.repository';
import { ReplayResultRepository } from '../persistence/repositories/replay-result.repository';
import type { InsertReplayResultInput } from '../persistence/repositories/replay-result.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { ReplayRun } from '../persistence/schemas/replay-run.schema';
import {
  REPLAY_QUEUE_CONCURRENCY,
  REPLAY_QUEUE_NAME,
  ReplayJobData,
} from '../queue/queue.constants';
import { REPLAY_EXECUTOR } from './replay-executor.token';
import type {
  ReplayExecution,
  ReplayExecutionRequest,
  ReplayExecutor,
} from './replay-executor.token';
import {
  REPLAY_EXECUTOR_ERROR,
  REPLAY_WORKER_OPTIONS,
  ReplayProcessor,
  ReplayWorkerConfig,
} from './replay.processor';

// Μοναδικό prefix ανά run — ο worker του test δεν αγγίζει keys άλλου run.
const TEST_PREFIX = `test-replay-${process.pid}-${Date.now()}`;

/** Το Redis του `docker-compose.yml` — ίδιο σημείο με το triage spec. */
const stubConfig: ReplayWorkerConfig = {
  redisHost: '127.0.0.1',
  redisPort: 6380,
  redisPassword: '',
  redisTls: false,
};

function job(runId: string): Job<ReplayJobData> {
  return {
    id: `replay-${runId}`,
    name: REPLAY_QUEUE_NAME,
    data: { runId },
    attemptsMade: 0,
  } as unknown as Job<ReplayJobData>;
}

function entry(
  zohoMessageId: string,
  overrides: Partial<ReplayCorpusEntry> = {},
): ReplayCorpusEntry {
  return {
    auditId: `audit-${zohoMessageId}`,
    zohoMessageId,
    sentPrompt: 'το κείμενο που έφυγε',
    classification: { isSupportRequest: true },
    inputTokens: 100,
    outputTokens: 20,
    status: 'NEEDS_REVIEW',
    decisionPath: 'LLM',
    ...overrides,
  };
}

const storedRun = {
  filters: { limit: 500, status: 'NEEDS_REVIEW' },
  candidateConfig: {
    model: 'candidate/model',
    temperature: 0,
    llmSupportConfidenceThreshold: 0.75,
    llmNotSupportConfidenceThreshold: 0.85,
    llmDepartmentConfidenceThreshold: 0.6,
    llmSkippedRuleConfidenceThreshold: 0.7,
    zohoDeskDepartments: [],
    zohoMailSkippedRules: [],
    zohoDeskPriorities: [],
  },
  status: 'RUNNING',
  promptVersion: 'v5',
  settingsVersion: 11,
} as unknown as ReplayRun;

/** Ένα αποτέλεσμα «καμία αλλαγή» — ό,τι επιστρέφει ο executor στη σιγουριά. */
const unchanged: ReplayExecution = {
  newDecision: {
    classification: { isSupportRequest: true } as never,
    outcome: { kind: 'NEEDS_REVIEW' },
  },
  changed: false,
  changedFields: [],
  usage: { inputTokens: 90, outputTokens: 15 },
};

describe('ReplayProcessor (D34, T87 — ο κύκλος ζωής του run)', () => {
  let processor: ReplayProcessor;
  let markRunning: jest.Mock<Promise<boolean>, [string]>;
  let markDone: jest.Mock<Promise<boolean>, [string]>;
  let markFailed: jest.Mock<Promise<boolean>, [string, string]>;
  let incrementCounters: jest.Mock;
  let findById: jest.Mock<Promise<ReplayRun | null>, [string]>;
  let findStatus: jest.Mock<Promise<ReplayRunStatus | null>, [string]>;
  let selectReplayCorpus: jest.Mock<Promise<ReplayCorpus>, [unknown]>;
  let append: jest.Mock;
  let insert: jest.Mock<Promise<unknown>, [InsertReplayResultInput]>;
  let execute: jest.Mock<Promise<ReplayExecution>, [ReplayExecutionRequest]>;

  const build = async (): Promise<void> => {
    markRunning = jest.fn<Promise<boolean>, [string]>(() =>
      Promise.resolve(true),
    );
    markDone = jest.fn<Promise<boolean>, [string]>(() => Promise.resolve(true));
    markFailed = jest.fn<Promise<boolean>, [string, string]>(() =>
      Promise.resolve(true),
    );
    incrementCounters = jest.fn(() => Promise.resolve());
    findById = jest.fn<Promise<ReplayRun | null>, [string]>(() =>
      Promise.resolve(storedRun),
    );
    findStatus = jest.fn<Promise<ReplayRunStatus | null>, [string]>(() =>
      Promise.resolve('RUNNING'),
    );
    selectReplayCorpus = jest.fn<Promise<ReplayCorpus>, [unknown]>(() =>
      Promise.resolve({
        matched: 2,
        ineligible: 0,
        entries: [entry('msg-1'), entry('msg-2')],
      }),
    );
    append = jest.fn(() => Promise.resolve());
    insert = jest.fn<Promise<unknown>, [InsertReplayResultInput]>(() =>
      Promise.resolve({ _id: 'result-1' }),
    );
    execute = jest.fn<Promise<ReplayExecution>, [ReplayExecutionRequest]>(() =>
      Promise.resolve(unchanged),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        ReplayProcessor,
        { provide: AppConfigService, useValue: stubConfig },
        {
          provide: REPLAY_WORKER_OPTIONS,
          useValue: { prefix: TEST_PREFIX },
        },
        {
          provide: ReplayRunRepository,
          useValue: {
            markRunning,
            markDone,
            markFailed,
            incrementCounters,
            findById,
            findStatus,
          },
        },
        { provide: ReplayResultRepository, useValue: { insert } },
        {
          provide: ClassificationAuditRepository,
          useValue: { selectReplayCorpus, append },
        },
        {
          provide: REPLAY_EXECUTOR,
          useValue: { execute } as ReplayExecutor,
        },
      ],
    }).compile();

    processor = moduleRef.get(ReplayProcessor);
  };

  beforeEach(async () => {
    await build();
  });

  describe('PENDING → RUNNING → DONE', () => {
    it('παίρνει το run με τη μετάβαση, τρέχει τα επιλέξιμα και το κλείνει', async () => {
      await processor.process(job('run-1'));

      expect(markRunning).toHaveBeenCalledWith('run-1');
      expect(execute).toHaveBeenCalledTimes(2);
      expect(markDone).toHaveBeenCalledWith('run-1');
      expect(markFailed).not.toHaveBeenCalled();
    });

    it('διαβάζει το corpus από τα φίλτρα του ίδιου του run', async () => {
      await processor.process(job('run-1'));

      expect(selectReplayCorpus).toHaveBeenCalledWith({
        limit: 500,
        status: 'NEEDS_REVIEW',
      });
    });

    it('δίνει στον executor το μήνυμα, το candidate snapshot και το runId', async () => {
      await processor.process(job('run-1'));

      expect(execute.mock.calls[0][0]).toEqual({
        runId: 'run-1',
        entry: entry('msg-1'),
        candidateConfig: storedRun.candidateConfig,
      });
    });

    it('γράφει ένα ReplayResult ανά μήνυμα, με την παλιά απόφαση', async () => {
      await processor.process(job('run-1'));

      expect(insert).toHaveBeenCalledTimes(2);
      expect(insert.mock.calls[0][0]).toEqual({
        runId: 'run-1',
        auditId: 'audit-msg-1',
        zohoMessageId: 'msg-1',
        oldDecision: {
          classification: { isSupportRequest: true },
          status: 'NEEDS_REVIEW',
          decisionPath: 'LLM',
        },
        newDecision: unchanged.newDecision,
        changed: false,
        changedFields: [],
        usage: { inputTokens: 90, outputTokens: 15 },
      });
    });

    it('μετράει processed ανά μήνυμα, και changed μόνο όταν άλλαξε κάτι', async () => {
      execute
        .mockResolvedValueOnce({
          ...unchanged,
          changed: true,
          changedFields: ['category'],
        })
        .mockResolvedValueOnce(unchanged);

      await processor.process(job('run-1'));

      expect(incrementCounters).toHaveBeenNthCalledWith(1, 'run-1', {
        processed: 1,
        changed: 1,
        failed: 0,
      });
      expect(incrementCounters).toHaveBeenNthCalledWith(2, 'run-1', {
        processed: 1,
        changed: 0,
        failed: 0,
      });
    });

    it('καλεί τον executor ένα-ένα, ποτέ παράλληλα', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      execute.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return unchanged;
      });
      selectReplayCorpus.mockResolvedValue({
        matched: 3,
        ineligible: 0,
        entries: [entry('a'), entry('b'), entry('c')],
      });

      await processor.process(job('run-1'));

      expect(maxInFlight).toBe(1);
      expect(execute).toHaveBeenCalledTimes(3);
    });

    it('ένα run χωρίς επιλέξιμα κλείνει DONE χωρίς καμία κλήση', async () => {
      selectReplayCorpus.mockResolvedValue({
        matched: 3,
        ineligible: 3,
        entries: [],
      });

      await processor.process(job('run-1'));

      expect(execute).not.toHaveBeenCalled();
      expect(markDone).toHaveBeenCalledWith('run-1');
    });
  });

  describe('ένα run δεν τρέχει δύο φορές', () => {
    it('όταν η μετάβαση αποτύχει, το job τελειώνει αθόρυβα', async () => {
      markRunning.mockResolvedValue(false);

      await expect(processor.process(job('run-1'))).resolves.toBeUndefined();

      expect(selectReplayCorpus).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(markDone).not.toHaveBeenCalled();
      expect(markFailed).not.toHaveBeenCalled();
    });
  });

  describe('σφάλμα ανά μήνυμα — το run συνεχίζει', () => {
    it('ο executor πετά: γράφεται result με κωδικό, failed++, το run τελειώνει', async () => {
      execute
        .mockRejectedValueOnce(new Error('το μοντέλο δεν απάντησε'))
        .mockResolvedValueOnce(unchanged);

      await processor.process(job('run-1'));

      expect(insert).toHaveBeenCalledTimes(2);
      expect(insert.mock.calls[0][0]).toMatchObject({
        zohoMessageId: 'msg-1',
        newDecision: null,
        changed: false,
        changedFields: [],
        usage: null,
        error: REPLAY_EXECUTOR_ERROR,
      });
      expect(incrementCounters).toHaveBeenNthCalledWith(1, 'run-1', {
        processed: 1,
        changed: 0,
        failed: 1,
      });
      expect(markDone).toHaveBeenCalledWith('run-1');
      expect(markFailed).not.toHaveBeenCalled();
    });

    it('δεν γράφει ποτέ στο result το μήνυμα του σφάλματος — μόνο κωδικό', async () => {
      execute.mockRejectedValue(new Error('περιεχόμενο email που διέρρευσε'));

      await processor.process(job('run-1'));

      const written = JSON.stringify(insert.mock.calls[0][0]);
      expect(written).not.toContain('περιεχόμενο email');
    });

    it('ο executor επιστρέφει error (π.χ. SCHEMA_MISMATCH): κωδικός αυτούσιος, failed++', async () => {
      execute.mockResolvedValue({
        newDecision: null,
        changed: false,
        changedFields: [],
        usage: null,
        error: 'SCHEMA_MISMATCH',
      });

      await processor.process(job('run-1'));

      expect(insert.mock.calls[0][0]).toMatchObject({
        error: 'SCHEMA_MISMATCH',
      });
      expect(incrementCounters).toHaveBeenNthCalledWith(1, 'run-1', {
        processed: 1,
        changed: 0,
        failed: 1,
      });
      expect(markDone).toHaveBeenCalledWith('run-1');
    });
  });

  describe('σφάλμα του ίδιου του run — ποτέ κολλημένο RUNNING', () => {
    it('όταν χαθεί η Mongo στο corpus, το run γίνεται FAILED και το job αποτυγχάνει', async () => {
      selectReplayCorpus.mockRejectedValue(
        Object.assign(new Error('σύνδεση'), { name: 'MongoNetworkError' }),
      );

      await expect(processor.process(job('run-1'))).rejects.toThrow();

      expect(markFailed).toHaveBeenCalledWith('run-1', 'MongoNetworkError');
      expect(markDone).not.toHaveBeenCalled();
    });

    it('όταν αποτύχει η εγγραφή του result, το run γίνεται FAILED', async () => {
      insert.mockRejectedValue(
        Object.assign(new Error('γράψιμο'), { name: 'MongoWriteError' }),
      );

      await expect(processor.process(job('run-1'))).rejects.toThrow();

      expect(markFailed).toHaveBeenCalledWith('run-1', 'MongoWriteError');
    });

    it('όταν το run εξαφανιστεί ανάμεσα στη μετάβαση και την ανάγνωση, γίνεται FAILED', async () => {
      findById.mockResolvedValue(null);

      await expect(processor.process(job('run-1'))).rejects.toThrow();

      expect(markFailed).toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });
  });

  /**
   * D35/T92 — ο reaper έχει την τελευταία λέξη. Αν κλείσει ένα run ενώ ο
   * worker του ζει ακόμη (αργούσε, δεν είχε πεθάνει), ο worker δεν επιτρέπεται
   * να συνεχίσει να γράφει σε νεκρό run.
   */
  describe('ο processor σέβεται τον reaper', () => {
    it('σταματά μόλις το run πάψει να είναι RUNNING, χωρίς να γράψει άλλο αποτέλεσμα', async () => {
      findStatus
        .mockResolvedValueOnce('RUNNING')
        .mockResolvedValueOnce('FAILED');

      await processor.process(job('run-1'));

      expect(execute).toHaveBeenCalledTimes(1);
      expect(insert).toHaveBeenCalledTimes(1);
      expect(incrementCounters).toHaveBeenCalledTimes(1);
    });

    it('δεν κλείνει το run που θέρισε ο reaper — ούτε DONE ούτε δεύτερο FAILED', async () => {
      findStatus.mockResolvedValue('FAILED');

      await expect(processor.process(job('run-1'))).resolves.toBeUndefined();

      expect(execute).not.toHaveBeenCalled();
      expect(markDone).not.toHaveBeenCalled();
      expect(markFailed).not.toHaveBeenCalled();
    });

    it('η εγκατάλειψη είναι ορατή στο log, ποτέ σιωπηλή', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      findStatus.mockResolvedValue('FAILED');

      await processor.process(job('run-1'));

      const logged = warn.mock.calls.map((call) => String(call[0]));
      expect(logged.some((line) => line.includes('run-1'))).toBe(true);
      expect(logged.some((line) => line.includes('FAILED'))).toBe(true);

      warn.mockRestore();
    });

    it('σταματά και όταν το run εξαφανιστεί εντελώς στη μέση', async () => {
      findStatus.mockResolvedValueOnce('RUNNING').mockResolvedValueOnce(null);

      await processor.process(job('run-1'));

      expect(execute).toHaveBeenCalledTimes(1);
      expect(markDone).not.toHaveBeenCalled();
    });

    it('ένα υγιές run ελέγχεται ανά μήνυμα και ολοκληρώνεται κανονικά', async () => {
      await processor.process(job('run-1'));

      expect(findStatus).toHaveBeenCalledTimes(2);
      expect(findStatus).toHaveBeenCalledWith('run-1');
      expect(execute).toHaveBeenCalledTimes(2);
      expect(markDone).toHaveBeenCalledWith('run-1');
    });
  });

  describe('απομόνωση από την παραγωγή (D34)', () => {
    it('δεν γράφει ποτέ στο classification_audit', async () => {
      await processor.process(job('run-1'));

      expect(append).not.toHaveBeenCalled();
    });
  });
});

/**
 * Ο worker ανοίγει **πραγματικό** connection στο Redis του `docker-compose`
 * (ίδιο μοτίβο με το lifecycle test του `TriageProcessor`): τα στοιχεία
 * σύνδεσης έρχονται από το `ConfigModule`, γιατί ένα stub χωρίς password δεν
 * θα γινόταν ποτέ ready και το test θα κρεμόταν αντί να αποτύχει.
 */
describe('ReplayProcessor — ο worker της ουράς replay', () => {
  const buildWithRealRedis = async (
    prefix: string,
  ): Promise<{ processor: ReplayProcessor; close: () => Promise<void> }> => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule],
      providers: [
        ReplayProcessor,
        { provide: REPLAY_WORKER_OPTIONS, useValue: { prefix } },
        { provide: ReplayRunRepository, useValue: {} },
        { provide: ReplayResultRepository, useValue: {} },
        { provide: ClassificationAuditRepository, useValue: {} },
        { provide: REPLAY_EXECUTOR, useValue: { execute: jest.fn() } },
      ],
    }).compile();

    const processor = moduleRef.get(ReplayProcessor);
    return { processor, close: () => moduleRef.close() };
  };

  it('τρέχει στην ουρά replay με concurrency 1 — ποτέ μαζί με το triage', async () => {
    const { processor, close } = await buildWithRealRedis(
      `${TEST_PREFIX}-queue`,
    );

    processor.onApplicationBootstrap();
    const worker = processor.getWorker();

    expect(worker?.name).toBe(REPLAY_QUEUE_NAME);
    expect(worker?.name).not.toBe('triage');
    expect(worker?.opts.concurrency).toBe(REPLAY_QUEUE_CONCURRENCY);
    expect(worker?.opts.concurrency).toBe(1);

    await close();
  }, 30_000);

  it('κλείνει worker και connection στο shutdown', async () => {
    const { processor, close } = await buildWithRealRedis(
      `${TEST_PREFIX}-lifecycle`,
    );

    processor.onApplicationBootstrap();
    const worker = processor.getWorker();
    expect(worker?.isRunning()).toBe(true);

    // Το ίδιο ioredis instance που έφτιαξε ο processor — αν μείνει ανοιχτό, το
    // jest δεν τερματίζει ποτέ. Το `quit()` επιστρέφει μόλις απαντήσει το
    // QUIT· το socket κλείνει έναν κύκλο αργότερα, γι' αυτό το `end` event.
    const client = await worker!.client;
    const disconnected = new Promise<void>((resolve) =>
      client.once('end', () => resolve()),
    );

    await close();
    await disconnected;

    expect(client.status).toBe('end');
    expect(processor.getWorker()).toBeNull();
  }, 30_000);
});
