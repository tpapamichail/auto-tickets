import { Logger } from '@nestjs/common';

import { Classification } from '../classification/llm/classification.schema';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { MetricsService } from '../metrics/metrics.service';
import {
  ProcessedMessageRepository,
  StatusPatch,
} from '../persistence/repositories/processed-message.repository';
import { ProcessedMessage } from '../persistence/schemas/processed-message.schema';
import { Decision, PipelineContext } from './pipeline.types';
import { ActResult, ActStage } from './stages/act.stage';
import { DecisionOutcome } from './stages/decide.stage';
import { FetchContentStage } from './stages/fetch-content.stage';
import { FinalizeStage } from './stages/finalize.stage';
import { LlmStage } from './stages/llm.stage';
import { NormalizeStage } from './stages/normalize.stage';
import { RuleStage } from './stages/rule.stage';
import { TriagePipeline } from './triage.pipeline';
import { TriageJobHandler, TriageProcessor } from './triage.processor';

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

const CREATE_TICKET: DecisionOutcome = {
  decision: { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
  decisionPath: 'LLM',
};

const RULE_SKIP: DecisionOutcome = {
  decision: { kind: 'SKIP', reason: 'AUTO_SUBMITTED' },
  decisionPath: 'RULE',
};

function claimRecord(): ProcessedMessage {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: 'thr-1',
    folderId: 'inbox',
    fromAddress: 'pelatis@example.com',
    subject: 'Δεν μπαίνω στο cPanel',
    receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    status: 'CLAIMED',
    decisionPath: null,
    decision: null,
    deskTicketId: null,
    attempts: 0,
    lastError: null,
    shadowMode: true,
  };
}

/** Το snapshot που η pipeline παίρνει μία φορά ανά job (D17). */
const SETTINGS = { shadowMode: true } as unknown as SettingsSnapshot;

interface Harness {
  pipeline: TriagePipeline;
  calls: string[];
  snapshot: jest.Mock<Promise<SettingsSnapshot>, []>;
  findByMessageId: jest.Mock<Promise<ProcessedMessage | null>, [string]>;
  markStatus: jest.Mock<Promise<void>, [string, StatusPatch]>;
  fetch: jest.Mock<Promise<string>, [PipelineContext]>;
  normalize: jest.Mock<void, [PipelineContext, string, SettingsSnapshot]>;
  rules: jest.Mock<
    Promise<DecisionOutcome | null>,
    [PipelineContext, SettingsSnapshot]
  >;
  llm: jest.Mock<Promise<DecisionOutcome>, [PipelineContext, SettingsSnapshot]>;
  act: jest.Mock<
    Promise<ActResult>,
    [PipelineContext, Decision, SettingsSnapshot]
  >;
  finalize: jest.Mock<
    Promise<void>,
    [PipelineContext, DecisionOutcome, ActResult]
  >;
  recordFailure: jest.Mock<void, [string]>;
  setPipeline: jest.Mock<void, [TriageJobHandler]>;
}

function createHarness(
  overrides: {
    ruleOutcome?: DecisionOutcome | null;
    record?: ProcessedMessage | null;
  } = {},
): Harness {
  const calls: string[] = [];

  const findByMessageId = jest.fn<Promise<ProcessedMessage | null>, [string]>(
    () =>
      Promise.resolve(
        overrides.record === undefined ? claimRecord() : overrides.record,
      ),
  );
  const markStatus = jest.fn<Promise<void>, [string, StatusPatch]>(() =>
    Promise.resolve(),
  );

  const fetch = jest.fn<Promise<string>, [PipelineContext]>(() => {
    calls.push('fetchContent');
    return Promise.resolve('<p>Γεια σας</p>');
  });

  const normalize = jest.fn<void, [PipelineContext, string, SettingsSnapshot]>(
    (ctx) => {
      calls.push('normalize');
      ctx.bodyText = 'Γεια σας';
      ctx.redactedText = 'Γεια σας';
    },
  );

  const rules = jest.fn<
    Promise<DecisionOutcome | null>,
    [PipelineContext, SettingsSnapshot]
  >(() => {
    calls.push('rules');
    return Promise.resolve(
      overrides.ruleOutcome === undefined ? null : overrides.ruleOutcome,
    );
  });

  const llm = jest.fn<
    Promise<DecisionOutcome>,
    [PipelineContext, SettingsSnapshot]
  >(() => {
    calls.push('llm');
    return Promise.resolve(CREATE_TICKET);
  });

  const act = jest.fn<
    Promise<ActResult>,
    [PipelineContext, Decision, SettingsSnapshot]
  >(() => {
    calls.push('act');
    return Promise.resolve({
      executed: false,
      wouldBe: CREATE_TICKET.decision,
    });
  });

  const finalize = jest.fn<
    Promise<void>,
    [PipelineContext, DecisionOutcome, ActResult]
  >(() => {
    calls.push('finalize');
    return Promise.resolve();
  });

  const recordFailure = jest.fn<void, [string]>();
  const setPipeline = jest.fn<void, [TriageJobHandler]>();
  const snapshot = jest.fn<Promise<SettingsSnapshot>, []>(() =>
    Promise.resolve(SETTINGS),
  );

  const pipeline = new TriagePipeline(
    { setPipeline } as unknown as TriageProcessor,
    { findByMessageId, markStatus } as unknown as ProcessedMessageRepository,
    { execute: fetch } as unknown as FetchContentStage,
    { execute: normalize } as unknown as NormalizeStage,
    { execute: rules } as unknown as RuleStage,
    { execute: llm } as unknown as LlmStage,
    { execute: act } as unknown as ActStage,
    { execute: finalize } as unknown as FinalizeStage,
    { recordFailure } as unknown as MetricsService,
    { snapshot } as unknown as SettingsService,
  );

  return {
    pipeline,
    calls,
    snapshot,
    findByMessageId,
    markStatus,
    fetch,
    normalize,
    rules,
    llm,
    act,
    finalize,
    recordFailure,
    setPipeline,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('TriagePipeline — σειρά των stages', () => {
  it('εκτελεί fetch → normalize → rules → llm → act → finalize', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    expect(harness.calls).toEqual([
      'fetchContent',
      'normalize',
      'rules',
      'llm',
      'act',
      'finalize',
    ]);
  });

  it('παρακάμπτει το LLM όταν αποφασίσει κανόνας', async () => {
    const harness = createHarness({ ruleOutcome: RULE_SKIP });

    await harness.pipeline.run('msg-1');

    expect(harness.llm).not.toHaveBeenCalled();
    expect(harness.calls).toEqual([
      'fetchContent',
      'normalize',
      'rules',
      'act',
      'finalize',
    ]);
  });

  it('περνά στο act την απόφαση του κανόνα', async () => {
    const harness = createHarness({ ruleOutcome: RULE_SKIP });

    await harness.pipeline.run('msg-1');

    expect(harness.act.mock.calls[0][1]).toEqual(RULE_SKIP.decision);
  });

  it('περνά στο act την απόφαση του LLM όταν δεν έκοψε κανόνας', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    expect(harness.act.mock.calls[0][1]).toEqual(CREATE_TICKET.decision);
  });

  it('περνά στο finalize το αποτέλεσμα του act μαζί με το μονοπάτι', async () => {
    const harness = createHarness({ ruleOutcome: RULE_SKIP });

    await harness.pipeline.run('msg-1');

    const [, outcome, actResult] = harness.finalize.mock.calls[0];
    expect(outcome).toEqual(RULE_SKIP);
    expect(actResult.executed).toBe(false);
  });
});

describe('TriagePipeline — context', () => {
  it('χτίζει το summary από την εγγραφή του claim', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    expect(harness.fetch.mock.calls[0][0]).toMatchObject({
      zohoMessageId: 'msg-1',
      summary: {
        messageId: 'msg-1',
        folderId: 'inbox',
        fromAddress: 'pelatis@example.com',
        subject: 'Δεν μπαίνω στο cPanel',
      },
    });
  });

  it('κρατά το ίδιο context σε όλα τα stages', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    const ctx = harness.fetch.mock.calls[0][0];
    expect(harness.rules.mock.calls[0][0]).toBe(ctx);
    expect(harness.act.mock.calls[0][0]).toBe(ctx);
    expect(harness.finalize.mock.calls[0][0]).toBe(ctx);
  });

  it('καταγράφει την απόφαση και το μονοπάτι πάνω στο context', async () => {
    const harness = createHarness({ ruleOutcome: RULE_SKIP });

    await harness.pipeline.run('msg-1');

    const ctx = harness.finalize.mock.calls[0][0];
    expect(ctx.decision).toEqual(RULE_SKIP.decision);
    expect(ctx.decisionPath).toBe('RULE');
  });

  it('πετά χωρίς να αγγίξει stage όταν λείπει η εγγραφή του claim', async () => {
    const harness = createHarness({ record: null });

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow(/msg-1/);
    expect(harness.fetch).not.toHaveBeenCalled();
  });
});

describe('TriagePipeline — σφάλμα σε stage', () => {
  it('γράφει NEEDS_REVIEW και όχι FAILED', async () => {
    const harness = createHarness();
    harness.fetch.mockRejectedValue(new Error('zoho κάτω'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow('zoho κάτω');

    expect(harness.markStatus).toHaveBeenCalledTimes(1);
    expect(harness.markStatus.mock.calls[0][1].status).toBe('NEEDS_REVIEW');
  });

  it('δεν μετατρέπει ποτέ σφάλμα σε SKIP', async () => {
    const harness = createHarness();
    harness.rules.mockRejectedValue(new Error('mongo κάτω'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow();

    expect(harness.markStatus.mock.calls[0][1].status).not.toBe('SKIPPED');
  });

  it('σημειώνει FALLBACK ως μονοπάτι και τον κωδικό του σταδίου στο lastError', async () => {
    const harness = createHarness();
    harness.llm.mockRejectedValue(new Error('boom'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow();

    const patch = harness.markStatus.mock.calls[0][1];
    expect(patch.decisionPath).toBe('FALLBACK');
    expect(patch.lastError).toContain('llm');
  });

  it('μετρά την αποτυχία με το όνομα του σταδίου που έσπασε', async () => {
    const harness = createHarness();
    harness.act.mockRejectedValue(new Error('desk κάτω'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow();

    expect(harness.recordFailure).toHaveBeenCalledWith('act');
  });

  it('ξαναπετά το σφάλμα ώστε το BullMQ να κάνει retry — καμία σιωπηλή κατάποση', async () => {
    const harness = createHarness();
    harness.finalize.mockRejectedValue(new Error('mongo κάτω'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow('mongo κάτω');
  });

  it('ξαναπετά το αρχικό σφάλμα ακόμη κι αν αποτύχει και η εγγραφή NEEDS_REVIEW', async () => {
    const harness = createHarness();
    harness.fetch.mockRejectedValue(new Error('zoho κάτω'));
    harness.markStatus.mockRejectedValue(new Error('mongo κάτω'));

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow('zoho κάτω');
  });

  it('δεν γράφει ποτέ το μήνυμα του σφάλματος αυτούσιο στο lastError', async () => {
    const harness = createHarness();
    harness.fetch.mockRejectedValue(
      new Error('ο κωδικός του πελάτη είναι hunter2'),
    );

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow();

    expect(String(harness.markStatus.mock.calls[0][1].lastError)).not.toContain(
      'hunter2',
    );
  });
});

describe('TriagePipeline — σύνδεση με τον worker', () => {
  it('δηλώνεται στον worker κατά την αρχικοποίηση', () => {
    const harness = createHarness();

    harness.pipeline.onModuleInit();

    expect(harness.setPipeline).toHaveBeenCalledTimes(1);
  });

  it('ο handler που δηλώνεται τρέχει την pipeline για το id του job', async () => {
    const harness = createHarness();
    harness.pipeline.onModuleInit();

    const handler = harness.setPipeline.mock.calls[0][0];
    await handler({ data: { zohoMessageId: 'msg-1' } } as never);

    expect(harness.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('TriagePipeline — logs', () => {
  it('κάθε γραμμή φέρει το zohoMessageId και κανένα περιεχόμενο email', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const harness = createHarness();
    harness.normalize.mockImplementation((ctx) => {
      ctx.bodyText = 'μυστικό περιεχόμενο πελάτη';
      ctx.redactedText = 'μυστικό περιεχόμενο πελάτη';
    });

    await harness.pipeline.run('msg-1');

    expect(log).toHaveBeenCalled();
    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).toContain('msg-1');
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
    }
  });
});

describe('TriagePipeline — ένα snapshot ρυθμίσεων ανά job (D17)', () => {
  it('διαβάζει τις ρυθμίσεις μία φορά και τις περνά σε κάθε stage', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    // Μία ανάγνωση: αλλιώς ένα μήνυμα θα μπορούσε να περάσει το llm stage με
    // το παλιό κατώφλι και το act stage με το νέο — ταξινόμηση που δεν
    // αντιστοιχεί σε καμία ρύθμιση που υπήρξε ποτέ.
    expect(harness.snapshot).toHaveBeenCalledTimes(1);
    expect(harness.normalize).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      SETTINGS,
    );
    expect(harness.rules).toHaveBeenCalledWith(expect.anything(), SETTINGS);
    expect(harness.llm).toHaveBeenCalledWith(expect.anything(), SETTINGS);
    expect(harness.act).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      SETTINGS,
    );
  });
});
