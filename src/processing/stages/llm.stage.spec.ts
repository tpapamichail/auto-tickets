import { Logger } from '@nestjs/common';

import { LlmClassifierService } from '../../classification/llm/classifier.service';
import { MetricsService } from '../../metrics/metrics.service';
import { Classification } from '../../classification/llm/classification.schema';
import { Decision, PipelineContext } from '../pipeline.types';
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

function createStage(decision: Decision): {
  stage: LlmStage;
  classify: jest.Mock<Promise<Decision>, [PipelineContext]>;
  setCircuitBreakerOpen: jest.Mock<void, [boolean]>;
} {
  const classify = jest.fn<Promise<Decision>, [PipelineContext]>(() =>
    Promise.resolve(decision),
  );
  const setCircuitBreakerOpen = jest.fn<void, [boolean]>();

  return {
    stage: new LlmStage(
      { classify } as unknown as LlmClassifierService,
      { setCircuitBreakerOpen } as unknown as MetricsService,
    ),
    classify,
    setCircuitBreakerOpen,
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

  it('περνά το context στον classifier αυτούσιο', async () => {
    const { stage, classify } = createStage({
      kind: 'CREATE_TICKET',
      classification: CLASSIFICATION,
    });
    const ctx = context();

    await stage.execute(ctx);

    expect(classify).toHaveBeenCalledWith(ctx);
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
