import { Logger } from '@nestjs/common';

import {
  RuleEngineService,
  RuleOutcome,
} from '../../classification/rules/rule-engine.service';
import type { RuleEngineSettings } from '../../classification/rules/rule-engine.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { PipelineContext } from '../pipeline.types';
import { RuleStage } from './rule.stage';

/** Οι λίστες που η pipeline περνά στο stage, μέσα στο context (D17, T30). */
const SETTINGS = {
  blockedDomains: [],
  dropSenders: [],
} as unknown as SettingsSnapshot;

function context(): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      threadId: 'thr-1',
      folderId: 'inbox',
      fromAddress: 'noreply@example.com',
      subject: 'Newsletter',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    settings: SETTINGS,
    bodyText: 'Το μυστικό περιεχόμενο του newsletter',
    redactedText: 'Το μυστικό περιεχόμενο του newsletter',
  };
}

function createStage(outcome: RuleOutcome | null): {
  stage: RuleStage;
  evaluate: jest.Mock<
    Promise<RuleOutcome | null>,
    [PipelineContext, RuleEngineSettings]
  >;
} {
  const evaluate = jest.fn<
    Promise<RuleOutcome | null>,
    [PipelineContext, RuleEngineSettings]
  >(() => Promise.resolve(outcome));

  const stage = new RuleStage({ evaluate } as unknown as RuleEngineService);

  return { stage, evaluate };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('RuleStage', () => {
  it('επιστρέφει null όταν κανένας κανόνας δεν αποφασίζει — σειρά για το LLM', async () => {
    const { stage } = createStage(null);

    await expect(stage.execute(context())).resolves.toBeNull();
  });

  it('χαρακτηρίζει RULE την απόρριψη από κανόνα', async () => {
    const outcome: RuleOutcome = { kind: 'SKIP', reason: 'DROP_SENDER' };
    const { stage } = createStage(outcome);

    await expect(stage.execute(context())).resolves.toEqual({
      decision: outcome,
      decisionPath: 'RULE',
    });
  });

  it('χαρακτηρίζει THREAD_MATCH την αντιστοίχιση σε υπάρχον ticket', async () => {
    const outcome: RuleOutcome = {
      kind: 'APPEND_TO_TICKET',
      deskTicketId: 'ticket-42',
    };
    const { stage } = createStage(outcome);

    await expect(stage.execute(context())).resolves.toEqual({
      decision: outcome,
      decisionPath: 'THREAD_MATCH',
    });
  });

  it('περνά ολόκληρο το context και τις ρυθμίσεις (από ctx.settings) στον rule engine', async () => {
    const { stage, evaluate } = createStage(null);
    const ctx = context();

    await stage.execute(ctx);

    expect(evaluate).toHaveBeenCalledWith(ctx, SETTINGS);
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const { stage } = createStage({ kind: 'SKIP', reason: 'DROP_SENDER' });

    await stage.execute(context());

    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });

  it('καταγράφει τον λόγο απόρριψης ως κωδικό', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const { stage } = createStage({ kind: 'SKIP', reason: 'AUTO_SUBMITTED' });

    await stage.execute(context());

    expect(JSON.stringify(log.mock.calls)).toContain('AUTO_SUBMITTED');
  });
});
