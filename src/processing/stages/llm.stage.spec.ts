import { Logger } from '@nestjs/common';

import { LlmClassifierService } from '../../classification/llm/classifier.service';
import type { LlmClassifierSettings } from '../../classification/llm/classifier.service';
import { PROMPT_VERSION } from '../../classification/llm/prompt';
import { MetricsService } from '../../metrics/metrics.service';
import { ClassificationAuditRepository } from '../../persistence/repositories/classification-audit.repository';
import { Classification } from '../../classification/llm/classification.schema';
import { Decision, PipelineContext } from '../pipeline.types';
import { DecisionOutcome } from './decide.stage';
import { LlmStage } from './llm.stage';

const CLASSIFICATION: Classification = {
  isSupportRequest: true,
  confidence: 0.9,
  reasoning: 'Ο πελάτης αναφέρει πρόβλημα.',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα πρόσβασης',
  summary: 'Δεν μπαίνει στο cPanel.',
  containsCredentials: false,
};

function context(): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      threadId: 'thr-1',
      folderId: 'inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν μπαίνω στο cPanel',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    bodyText: 'Το μυστικό περιεχόμενο του πελάτη',
    redactedText: 'Το μυστικό περιεχόμενο του πελάτη',
  };
}

/** Το κατώφλι είναι το ίδιο και για τις δύο κατευθύνσεις στα tests. */
const THRESHOLD = 0.7;

/** Τα κατώφλια που η pipeline περνά στο stage (D17). */
const SETTINGS = {
  llmSupportConfidenceThreshold: THRESHOLD,
  llmNotSupportConfidenceThreshold: THRESHOLD,
} as unknown as LlmClassifierSettings;

interface StageHarness {
  stage: { execute: (ctx: PipelineContext) => Promise<DecisionOutcome> };
  classify: jest.Mock<
    Promise<Decision>,
    [PipelineContext, LlmClassifierSettings]
  >;
  setCircuitBreakerOpen: jest.Mock<void, [boolean]>;
  findLatestClassification: jest.Mock<
    Promise<Record<string, unknown> | null>,
    [string, string]
  >;
}

function createStage(
  decision: Decision,
  stored: Record<string, unknown> | null = null,
): StageHarness {
  const classify = jest.fn<
    Promise<Decision>,
    [PipelineContext, LlmClassifierSettings]
  >(() => Promise.resolve(decision));
  const setCircuitBreakerOpen = jest.fn<void, [boolean]>();
  const findLatestClassification = jest.fn<
    Promise<Record<string, unknown> | null>,
    [string, string]
  >(() => Promise.resolve(stored));

  const stage = new LlmStage(
    { classify } as unknown as LlmClassifierService,
    { setCircuitBreakerOpen } as unknown as MetricsService,
    {
      findLatestClassification,
    } as unknown as ClassificationAuditRepository,
  );

  return {
    stage: { execute: (ctx) => stage.execute(ctx, SETTINGS) },
    classify,
    setCircuitBreakerOpen,
    findLatestClassification,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('LlmStage', () => {
  it('χαρακτηρίζει LLM τη δημιουργία ticket', async () => {
    const decision: Decision = {
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    };
    const { stage } = createStage(decision);

    await expect(stage.execute(context())).resolves.toEqual({
      decision,
      decisionPath: 'LLM',
    });
  });

  it('χαρακτηρίζει FALLBACK το ανοιχτό circuit breaker', async () => {
    const { stage } = createStage({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_UNAVAILABLE',
      detail: 'circuit_open',
    });

    const outcome = await stage.execute(context());

    expect(outcome.decisionPath).toBe('FALLBACK');
  });

  it('χαρακτηρίζει FALLBACK το σφάλμα κλήσης', async () => {
    const { stage } = createStage({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_ERROR',
    });

    const outcome = await stage.execute(context());

    expect(outcome.decisionPath).toBe('FALLBACK');
  });

  it('περνά το context αυτούσιο και τις ρυθμίσεις στον classifier', async () => {
    const { stage, classify } = createStage({
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    });
    const ctx = context();

    await stage.execute(ctx);

    expect(classify).toHaveBeenCalledWith(ctx, SETTINGS);
  });

  it('σημειώνει το circuit breaker ως ανοιχτό στις μετρικές', async () => {
    const { stage, setCircuitBreakerOpen } = createStage({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_UNAVAILABLE',
      detail: 'circuit_open',
    });

    await stage.execute(context());

    expect(setCircuitBreakerOpen).toHaveBeenCalledWith(true);
  });

  it('σημειώνει το circuit breaker ως κλειστό όταν το μοντέλο απάντησε', async () => {
    const { stage, setCircuitBreakerOpen } = createStage({
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    });

    await stage.execute(context());

    expect(setCircuitBreakerOpen).toHaveBeenCalledWith(false);
  });

  it('δεν αγγίζει το circuit breaker όταν δεν έγινε ποτέ κλήση', async () => {
    const { stage, setCircuitBreakerOpen } = createStage({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_EMPTY',
    });

    await stage.execute(context());

    expect(setCircuitBreakerOpen).not.toHaveBeenCalled();
  });

  it('ρωτά το μοντέλο όταν το μήνυμα δεν έχει ταξινομηθεί ποτέ', async () => {
    const { stage, classify } = createStage({
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    });

    await stage.execute(context());

    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const { stage } = createStage({
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    });

    await stage.execute(context());

    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });
});

/**
 * Το πραγματικό περιστατικό: αποτυχία του `act` (HTTP 422) έφερε δεύτερη
 * προσπάθεια, το μοντέλο απάντησε το αντίθετο με την ίδια βεβαιότητα και το
 * αίτημα του πελάτη αρχειοθετήθηκε. Η ταξινόμηση δεν επαναλαμβάνεται.
 */
describe('LlmStage — ντετερμινιστική επανάληψη', () => {
  /** Η απόφαση που θα έδινε ένα μοντέλο που άλλαξε γνώμη στη 2η προσπάθεια. */
  const FLIPPED: Decision = { kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' };

  it('δεν ξαναρωτά το μοντέλο όταν το μήνυμα έχει ήδη ταξινομηθεί', async () => {
    const { stage, classify } = createStage(FLIPPED, { ...CLASSIFICATION });

    await stage.execute(context());

    expect(classify).not.toHaveBeenCalled();
  });

  it('καταλήγει στην απόφαση της πρώτης προσπάθειας, όχι σε αυτή που θα έδινε τώρα το μοντέλο', async () => {
    const { stage } = createStage(FLIPPED, { ...CLASSIFICATION });

    const outcome = await stage.execute(context());

    expect(outcome).toEqual({
      decision: { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
      decisionPath: 'LLM',
    });
  });

  it('ζητά την ταξινόμηση του ίδιου μηνύματος και της τρέχουσας έκδοσης prompt', async () => {
    const { stage, findLatestClassification } = createStage(FLIPPED, {
      ...CLASSIFICATION,
    });

    await stage.execute(context());

    expect(findLatestClassification).toHaveBeenCalledWith(
      'msg-1',
      PROMPT_VERSION,
    );
  });

  it('επαναλαμβάνει και τη διστακτική κρίση: χαμηλό confidence ξαναδίνει NEEDS_REVIEW', async () => {
    const { stage } = createStage(
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
      { ...CLASSIFICATION, confidence: 0.4 },
    );

    const outcome = await stage.execute(context());

    expect(outcome.decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
    expect(outcome.decisionPath).toBe('LLM');
  });

  it('επαναλαμβάνει και την απόρριψη: αποθηκευμένο isSupportRequest=false ξαναδίνει SKIP', async () => {
    const { stage } = createStage(
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
      { ...CLASSIFICATION, isSupportRequest: false },
    );

    const outcome = await stage.execute(context());

    expect(outcome.decision).toMatchObject({
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
    });
  });

  it('δεν αγγίζει το gauge του circuit breaker, αφού καμία κλήση δεν έγινε', async () => {
    const { stage, setCircuitBreakerOpen } = createStage(FLIPPED, {
      ...CLASSIFICATION,
    });

    await stage.execute(context());

    expect(setCircuitBreakerOpen).not.toHaveBeenCalled();
  });

  it('ξαναρωτά το μοντέλο όταν η αποθηκευμένη ταξινόμηση δεν περνά το schema', async () => {
    const { stage, classify } = createStage(FLIPPED, {
      isSupportRequest: true,
    });

    await stage.execute(context());

    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('ξαναρωτά το μοντέλο όταν η ανάγνωση του ιστορικού αποτύχει — καμία διακοπή της pipeline', async () => {
    const harness = createStage(FLIPPED);
    harness.findLatestClassification.mockRejectedValue(new Error('mongo κάτω'));

    const outcome = await harness.stage.execute(context());

    expect(harness.classify).toHaveBeenCalledTimes(1);
    expect(outcome.decision).toEqual(FLIPPED);
  });

  it('δεν γράφει περιεχόμενο email στα logs της επανάληψης', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const { stage } = createStage(FLIPPED, { ...CLASSIFICATION });

    await stage.execute(context());

    expect(log).toHaveBeenCalled();
    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).toContain('msg-1');
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
    }
  });
});
