import { Logger } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection } from 'mongoose';

import { LlmClassifierService } from '../classification/llm/classifier.service';
import {
  CompletionResult,
  OpenRouterClient,
} from '../classification/llm/openrouter.client';
import { PROMPT_VERSION } from '../classification/llm/prompt';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { MetricsService } from '../metrics/metrics.service';
import { PersistenceModule } from '../persistence/persistence.module';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import { Decision, PipelineContext } from './pipeline.types';
import { ActResult, ActStage, DispositionResult } from './stages/act.stage';
import { DecisionOutcome } from './stages/decide.stage';
import { FetchContentStage } from './stages/fetch-content.stage';
import { FinalizeStage } from './stages/finalize.stage';
import { LlmStage } from './stages/llm.stage';
import { NormalizeStage } from './stages/normalize.stage';
import { RuleStage } from './stages/rule.stage';
import { TriagePipeline } from './triage.pipeline';
import { TriageJobHandler, TriageProcessor } from './triage.processor';

/**
 * Το περιστατικό παραγωγής, από άκρη σε άκρη.
 *
 * Πραγματικό email πελάτη («Ώρες λειτουργίας»): η πρώτη προσπάθεια το έκρινε
 * αίτημα υποστήριξης με βεβαιότητα 0.9, το `act` έσκασε με HTTP 422, το
 * μήνυμα πήγε σε `NEEDS_REVIEW` και το BullMQ ξαναδοκίμασε. Στη δεύτερη
 * προσπάθεια το ίδιο μοντέλο απάντησε **το αντίθετο** με την ίδια βεβαιότητα,
 * το μήνυμα έγινε `SKIPPED` και το email μετακινήθηκε στον `Processed`.
 *
 * Τα υπάρχοντα unit tests δεν το έπιαναν επειδή κανένα δεν είχε μοντέλο που
 * αλλάζει γνώμη. Εδώ ο classifier, τα repositories και η Mongo είναι
 * πραγματικά· mock είναι μόνο το HTTP προς το μοντέλο και τα stages που δεν
 * αφορούν το σενάριο.
 */

const HOURS_REQUEST = {
  isSupportRequest: true,
  confidence: 0.9,
  reasoning: 'Ο πελάτης ρωτά ώρες λειτουργίας για να πληρώσει παραγγελία.',
  category: 'other' as const,
  priority: 'Normal' as const,
  suggestedSubject: 'Ώρες λειτουργίας γραφείου',
  summary: 'Ζητά τις ώρες λειτουργίας ώστε να πληρώσει την παραγγελία.',
  containsCredentials: false,
};

/** Η ίδια βεβαιότητα, αντίθετη απάντηση — η ρίψη νομίσματος του περιστατικού. */
const FLIPPED = { ...HOURS_REQUEST, isSupportRequest: false };

const completion = (payload: unknown): CompletionResult => ({
  raw: JSON.stringify(payload),
  model: 'google/gemma-4-26b-a4b-it:free',
  usage: { promptTokens: 500, completionTokens: 80, totalTokens: 580 },
  latencyMs: 900,
});

const MESSAGE_ID = '1785240308370141700';

interface Harness {
  pipeline: TriagePipeline;
  complete: jest.Mock<Promise<CompletionResult>, [unknown]>;
  actExecute: jest.Mock<Promise<ActResult>, [PipelineContext, Decision]>;
  disposeOf: jest.Mock<Promise<DispositionResult>, [PipelineContext, Decision]>;
  audits: ClassificationAuditRepository;
}

describe('Επανάληψη μετά από αποτυχία του act (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let processedMessages: ProcessedMessageRepository;
  let audits: ClassificationAuditRepository;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    processedMessages = moduleRef.get(ProcessedMessageRepository);
    audits = moduleRef.get(ClassificationAuditRepository);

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

  beforeEach(async () => {
    await connection.dropDatabase();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Ολόκληρη η pipeline με πραγματικό classifier, repositories και Mongo. */
  function createHarness(): Harness {
    const settings = {
      llmSupportConfidenceThreshold: 0.7,
      llmNotSupportConfidenceThreshold: 0.7,
      llmCircuitBreakerFailures: 5,
      llmCircuitBreakerCooldownMs: 60_000,
      shadowMode: false,
    } as unknown as SettingsSnapshot;

    const metrics = {
      recordLlm: jest.fn(),
      recordMessage: jest.fn(),
      recordFailure: jest.fn(),
      setCircuitBreakerOpen: jest.fn(),
    } as unknown as MetricsService;

    // Πρώτη κλήση: αίτημα υποστήριξης. Δεύτερη (αν γίνει ποτέ): το αντίθετο.
    const complete = jest
      .fn<Promise<CompletionResult>, [unknown]>()
      .mockResolvedValueOnce(completion(HOURS_REQUEST))
      .mockResolvedValue(completion(FLIPPED));

    const classifier = new LlmClassifierService(
      { complete } as unknown as OpenRouterClient,
      audits,
      metrics,
    );

    const actExecute = jest.fn<Promise<ActResult>, [PipelineContext, Decision]>(
      () =>
        Promise.resolve({
          executed: true,
          deskWritesEnabled: true,
          deskTicketId: 'ticket-1',
        }),
    );
    const disposeOf = jest.fn<
      Promise<DispositionResult>,
      [PipelineContext, Decision]
    >(() => Promise.resolve({ applied: ['move'] }));
    const act = { execute: actExecute, disposeOf } as unknown as ActStage;

    const fetchContent = {
      execute: () => Promise.resolve('<p>Ποιες ώρες είστε ανοιχτά;</p>'),
    } as unknown as FetchContentStage;

    const normalize = {
      execute: (ctx: PipelineContext) => {
        ctx.bodyText = 'Ποιες ώρες είστε ανοιχτά;';
        ctx.redactedText = 'Ποιες ώρες είστε ανοιχτά;';
        // Το θέμα λογοκρίνεται και αυτό (T59): χωρίς `redactedSubject` ο
        // classifier γυρίζει CONTENT_UNAVAILABLE χωρίς να ρωτήσει το μοντέλο.
        ctx.redactedSubject = 'Ωράριο λειτουργίας';
      },
    } as unknown as NormalizeStage;

    const rules = {
      execute: () => Promise.resolve<DecisionOutcome | null>(null),
    } as unknown as RuleStage;

    const pipeline = new TriagePipeline(
      {
        setPipeline: jest.fn<void, [TriageJobHandler]>(),
      } as unknown as TriageProcessor,
      processedMessages,
      fetchContent,
      normalize,
      rules,
      new LlmStage(classifier, metrics, audits),
      act,
      new FinalizeStage(processedMessages, act, metrics),
      metrics,
      {
        snapshot: () => Promise.resolve(settings),
      } as unknown as SettingsService,
    );

    return { pipeline, complete, actExecute, disposeOf, audits };
  }

  const claim = async (): Promise<void> => {
    await processedMessages.claim({
      zohoMessageId: MESSAGE_ID,
      folderId: 'inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Ώρες λειτουργίας',
      receivedTime: new Date('2026-07-27T12:18:00.000Z'),
      shadowMode: false,
    });
  };

  const statusOf = async (): Promise<string | undefined> =>
    (await processedMessages.findByMessageId(MESSAGE_ID))?.status;

  /** Πρώτη προσπάθεια με το `act` να σκάει, όπως στα logs (HTTP 422). */
  const failFirstAttempt = async (harness: Harness): Promise<void> => {
    harness.actExecute.mockRejectedValueOnce(
      Object.assign(new Error('unprocessable'), { status: 422 }),
    );

    await expect(harness.pipeline.run(MESSAGE_ID)).rejects.toThrow();
    await expect(statusOf()).resolves.toBe('NEEDS_REVIEW');
  };

  it('η επανάληψη δεν ξαναρωτά το μοντέλο', async () => {
    const harness = createHarness();
    await claim();
    await failFirstAttempt(harness);

    await harness.pipeline.run(MESSAGE_ID);

    expect(harness.complete).toHaveBeenCalledTimes(1);
  });

  it('η επανάληψη καταλήγει στην ίδια απόφαση και ανοίγει το ticket', async () => {
    const harness = createHarness();
    await claim();
    await failFirstAttempt(harness);

    await harness.pipeline.run(MESSAGE_ID);

    expect(harness.actExecute.mock.calls[1][1]).toEqual({
      kind: 'CREATE_TICKET',
      classification: HOURS_REQUEST,
    });
    await expect(statusOf()).resolves.toBe('TICKETED');
  });

  it('δεν γράφει δεύτερη εγγραφή audit όταν δεν έγινε κλήση', async () => {
    const harness = createHarness();
    await claim();
    await failFirstAttempt(harness);

    await harness.pipeline.run(MESSAGE_ID);

    await expect(
      audits.findLatestClassification(MESSAGE_ID, PROMPT_VERSION),
    ).resolves.toMatchObject({ isSupportRequest: true });
  });

  /**
   * Το δεύτερο δίχτυ, μόνο του: εδώ η επαναχρησιμοποίηση είναι εκτός παιχνιδιού
   * (σαν να μην είχε προλάβει να γραφτεί audit) και το μοντέλο απαντά το
   * αντίθετο. Το μήνυμα **δεν** επιτρέπεται να καταλήξει `SKIPPED`.
   */
  describe('όταν το μοντέλο ξαναρωτηθεί και αλλάξει γνώμη', () => {
    const forgetStoredClassification = (): void => {
      jest.spyOn(audits, 'findLatestClassification').mockResolvedValue(null);
    };

    it('το μήνυμα μένει σε NEEDS_REVIEW αντί να γίνει SKIPPED', async () => {
      const harness = createHarness();
      await claim();
      await failFirstAttempt(harness);
      forgetStoredClassification();

      await harness.pipeline.run(MESSAGE_ID);

      expect(harness.complete).toHaveBeenCalledTimes(2);
      await expect(statusOf()).resolves.toBe('NEEDS_REVIEW');
    });

    it('το email δεν μετακινείται στον φάκελο των επεξεργασμένων', async () => {
      const harness = createHarness();
      await claim();
      await failFirstAttempt(harness);
      forgetStoredClassification();
      harness.disposeOf.mockClear();

      await harness.pipeline.run(MESSAGE_ID);

      expect(harness.disposeOf).not.toHaveBeenCalled();
    });

    it('η μπλοκαρισμένη μετάβαση φαίνεται σε warn με το zohoMessageId', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const harness = createHarness();
      await claim();
      await failFirstAttempt(harness);
      forgetStoredClassification();
      warn.mockClear();

      await harness.pipeline.run(MESSAGE_ID);

      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.some((line) => line.includes(MESSAGE_ID))).toBe(true);
      expect(lines.some((line) => line.includes('SKIPPED'))).toBe(true);
    });
  });

  /** Καμία παλινδρόμηση στην κανονική ροή: πρώτη φορά, κανονική ταξινόμηση. */
  it('μήνυμα χωρίς προηγούμενη ταξινόμηση ρωτά κανονικά το μοντέλο', async () => {
    const harness = createHarness();
    await claim();

    await harness.pipeline.run(MESSAGE_ID);

    expect(harness.complete).toHaveBeenCalledTimes(1);
    await expect(statusOf()).resolves.toBe('TICKETED');
  });
});
