import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';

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
import { ActResult, ActStage, PriorityMismatchError } from './stages/act.stage';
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

/** Το snapshot που η pipeline παίρνει μία φορά ανά job (D17, T30). */
const SETTINGS = { shadowMode: true } as unknown as SettingsSnapshot;

interface Harness {
  pipeline: TriagePipeline;
  calls: string[];
  snapshot: jest.Mock<Promise<SettingsSnapshot>, []>;
  findByMessageId: jest.Mock<Promise<ProcessedMessage | null>, [string]>;
  markStatus: jest.Mock<Promise<void>, [string, StatusPatch]>;
  fetch: jest.Mock<Promise<string>, [PipelineContext]>;
  normalize: jest.Mock<void, [PipelineContext, string]>;
  rules: jest.Mock<Promise<DecisionOutcome | null>, [PipelineContext]>;
  llm: jest.Mock<Promise<DecisionOutcome>, [PipelineContext]>;
  act: jest.Mock<Promise<ActResult>, [PipelineContext, Decision]>;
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
    /**
     * Τα status που βλέπουν οι **διαδοχικές** αναγνώσεις της εγγραφής: `[0]` η
     * αρχική της `run()`, και μετά μία ανά έλεγχο ζωής (D36). Η τελευταία τιμή
     * μένει για κάθε επόμενη ανάγνωση — έτσι ένα `['CLAIMED', 'FAILED']`
     * περιγράφει «κάποιος το σκότωσε ενώ ο worker έτρεχε».
     */
    statusSequence?: readonly ProcessedMessage['status'][];
    /**
     * Τιμές που θα επέστρεφε το `SettingsService.snapshot()` σε διαδοχικές
     * κλήσεις. Το T30 εγγυάται **ακριβώς μία** κλήση ανά job — άρα μόνο η
     * πρώτη τιμή πρέπει ποτέ να φανεί σε ένα stage, ό,τι κι αν θα επέστρεφε
     * μια (ανύπαρκτη σε αυτή την pipeline) δεύτερη κλήση.
     */
    settingsSequence?: readonly SettingsSnapshot[];
  } = {},
): Harness {
  const calls: string[] = [];

  let reads = 0;
  const findByMessageId = jest.fn<Promise<ProcessedMessage | null>, [string]>(
    () => {
      if (overrides.record !== undefined) {
        return Promise.resolve(overrides.record);
      }

      const record = claimRecord();
      const sequence = overrides.statusSequence;

      if (sequence !== undefined) {
        record.status = sequence[Math.min(reads, sequence.length - 1)];
      }

      reads += 1;
      return Promise.resolve(record);
    },
  );
  const markStatus = jest.fn<Promise<void>, [string, StatusPatch]>(() =>
    Promise.resolve(),
  );

  const fetch = jest.fn<Promise<string>, [PipelineContext]>(() => {
    calls.push('fetchContent');
    return Promise.resolve('<p>Γεια σας</p>');
  });

  const normalize = jest.fn<void, [PipelineContext, string]>((ctx) => {
    calls.push('normalize');
    ctx.bodyText = 'Γεια σας';
    ctx.redactedText = 'Γεια σας';
  });

  const rules = jest.fn<Promise<DecisionOutcome | null>, [PipelineContext]>(
    () => {
      calls.push('rules');
      return Promise.resolve(
        overrides.ruleOutcome === undefined ? null : overrides.ruleOutcome,
      );
    },
  );

  const llm = jest.fn<Promise<DecisionOutcome>, [PipelineContext]>(() => {
    calls.push('llm');
    return Promise.resolve(CREATE_TICKET);
  });

  const act = jest.fn<Promise<ActResult>, [PipelineContext, Decision]>(() => {
    calls.push('act');
    return Promise.resolve({
      executed: false,
      wouldBe: CREATE_TICKET.decision,
      deskWritesEnabled: true,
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

  const sequence = overrides.settingsSequence ?? [SETTINGS];
  const snapshot = jest.fn<Promise<SettingsSnapshot>, []>();
  sequence.forEach((value, index) => {
    if (index === sequence.length - 1) {
      snapshot.mockResolvedValue(value);
    } else {
      snapshot.mockResolvedValueOnce(value);
    }
  });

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

  /**
   * D31 — η ασυμφωνία προτεραιότητας **δεν** αποκτά δικό της μονοπάτι: περνά
   * από το ίδιο δίχτυ με κάθε άλλη αστοχία σταδίου και καταλήγει σε
   * `NEEDS_REVIEW`. Ποτέ σιωπηλή απόρριψη, και ποτέ ticket με λάθος
   * προτεραιότητα — το `finalize` δεν τρέχει καν.
   */
  it('η ασυμφωνία προτεραιότητας του act καταλήγει σε NEEDS_REVIEW', async () => {
    const harness = createHarness();
    harness.act.mockRejectedValue(
      new PriorityMismatchError('High', ['routine', 'critical']),
    );

    await expect(harness.pipeline.run('msg-1')).rejects.toThrow(
      PriorityMismatchError,
    );

    const patch = harness.markStatus.mock.calls[0][1];
    expect(patch.status).toBe('NEEDS_REVIEW');
    expect(patch.decisionPath).toBe('FALLBACK');
    expect(String(patch.lastError)).toContain('act');
    expect(harness.finalize).not.toHaveBeenCalled();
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

/**
 * **D36 / T95** — ο worker σέβεται τον reaper. Το περιστατικό της 2026-08-01:
 * ο claim reaper χαρακτήρισε `FAILED` μήνυμα του οποίου ο worker ζούσε ακόμη
 * (ο φορητός κοιμόταν, το `updatedAt` γερνούσε κανονικά), και ο worker
 * ολοκλήρωσε **δεύτερη χρεωμένη** κλήση στον πάροχο για απόφαση που το
 * `markStatus` απέρριψε τέσσερα δευτερόλεπτα αργότερα.
 *
 * Ο έλεγχος μπαίνει **μόνο** πριν από τα στάδια που κοστίζουν (`llm`) ή
 * γράφουν προς τα έξω (`act`).
 */
describe('TriagePipeline — εγκατάλειψη μηνύματος που δεν είναι πια δικό μας (D36)', () => {
  it('μήνυμα που γίνεται FAILED ενώ ο worker τρέχει δεν παράγει δεύτερη κλήση παρόχου', async () => {
    const harness = createHarness({ statusSequence: ['CLAIMED', 'FAILED'] });

    await harness.pipeline.run('msg-1');

    expect(harness.llm).not.toHaveBeenCalled();
    expect(harness.act).not.toHaveBeenCalled();
    expect(harness.calls).toEqual(['fetchContent', 'normalize', 'rules']);
  });

  it('FAILED ανάμεσα στο llm και το act αφήνει το act ανέγγιχτο', async () => {
    const harness = createHarness({
      statusSequence: ['CLAIMED', 'CLAIMED', 'FAILED'],
    });

    await harness.pipeline.run('msg-1');

    expect(harness.llm).toHaveBeenCalledTimes(1);
    expect(harness.act).not.toHaveBeenCalled();
    expect(harness.finalize).not.toHaveBeenCalled();
  });

  /** Ο έλεγχος είναι «άλλαξε το status», όχι «έγινε FAILED». */
  it('εγκαταλείπει το ίδιο όταν άλλος worker το έγραψε SKIPPED', async () => {
    const harness = createHarness({ statusSequence: ['CLAIMED', 'SKIPPED'] });

    await harness.pipeline.run('msg-1');

    expect(harness.llm).not.toHaveBeenCalled();
    expect(harness.act).not.toHaveBeenCalled();
  });

  /** Το `dismiss` του χειριστή (D33) γράφει `SKIPPED` πάνω σε ζωντανό πέρασμα. */
  it('εγκαταλείπει όταν ο χειριστής έκανε dismiss ενώ έτρεχε το πέρασμα', async () => {
    const harness = createHarness({
      statusSequence: ['CLAIMED', 'CLAIMED', 'SKIPPED'],
    });

    await harness.pipeline.run('msg-1');

    expect(harness.act).not.toHaveBeenCalled();
  });

  it('δεν γράφει NEEDS_REVIEW και δεν αγγίζει καθόλου το status', async () => {
    const harness = createHarness({ statusSequence: ['CLAIMED', 'FAILED'] });

    await harness.pipeline.run('msg-1');

    expect(harness.markStatus).not.toHaveBeenCalled();
    expect(harness.recordFailure).not.toHaveBeenCalled();
  });

  it('δεν πετά — το νεκρό μήνυμα δεν ξαναμπαίνει σε retry του BullMQ', async () => {
    const harness = createHarness({ statusSequence: ['CLAIMED', 'FAILED'] });

    await expect(harness.pipeline.run('msg-1')).resolves.toBeUndefined();
  });

  it('η εγκατάλειψη είναι ορατή: warn με το id, το στάδιο και την κατάσταση', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const harness = createHarness({ statusSequence: ['CLAIMED', 'FAILED'] });

    await harness.pipeline.run('msg-1');

    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.includes('msg-1'))).toBe(true);
    expect(lines.some((line) => line.includes('llm'))).toBe(true);
    expect(lines.some((line) => line.includes('FAILED'))).toBe(true);
  });

  it('μήνυμα που μένει CLAIMED σε όλη τη διαδρομή τρέχει ακριβώς όπως πριν', async () => {
    const harness = createHarness({
      statusSequence: ['CLAIMED', 'CLAIMED', 'CLAIMED'],
    });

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

  /**
   * **Το rerun του χειριστή (D33) περνά από `CLAIMED`.** Ο `RerunExecutor`
   * κάνει `applyOperatorAction({ from: 'NEEDS_REVIEW', to: 'CLAIMED' })`
   * **πριν** βάλει το job στην ουρά — αλλιώς αυτός ο έλεγχος θα σκότωνε κάθε
   * rerun. Ο στατικός έλεγχος κατοχυρώνει τη μετάβαση χωρίς να στήσει DI· το
   * επόμενο test δείχνει ότι το πέρασμα του rerun τρέχει ως το τέλος.
   */
  it('ο RerunExecutor βάζει το μήνυμα σε CLAIMED πριν το enqueue', () => {
    const source = readFileSync(
      join(__dirname, '..', 'admin', 'actions', 'rerun.executor.ts'),
      'utf8',
    );

    expect(source).toContain("to: 'CLAIMED'");
  });

  it('το πέρασμα του rerun δεν εγκαταλείπεται', async () => {
    const harness = createHarness();
    harness.pipeline.onModuleInit();

    const handler = harness.setPipeline.mock.calls[0][0];
    await handler({
      data: { zohoMessageId: 'msg-1', forceFreshClassification: true },
    } as never);

    expect(harness.llm).toHaveBeenCalledTimes(1);
    expect(harness.act).toHaveBeenCalledTimes(1);
    expect(harness.finalize).toHaveBeenCalledTimes(1);
  });

  /**
   * **Η επανάληψη του BullMQ ξεκινά από `NEEDS_REVIEW`, όχι από `CLAIMED`.**
   * Η πρώτη προσπάθεια που έσπασε άφησε το μήνυμα εκεί και ξαναπέταξε το
   * σφάλμα ώστε το job να ξαναδοκιμαστεί (ως 5 φορές). Ένας έλεγχος «status
   * !== CLAIMED» θα μετέτρεπε **κάθε** retry σε σιωπηλό no-op και θα άφηνε
   * κάθε παροδική αστοχία μόνιμη — γι' αυτό ο έλεγχος είναι «άλλαξε το status
   * από τότε που ξεκίνησε αυτό το πέρασμα».
   */
  it('η επανάληψη του BullMQ πάνω σε NEEDS_REVIEW τρέχει κανονικά', async () => {
    const harness = createHarness({
      statusSequence: ['NEEDS_REVIEW', 'NEEDS_REVIEW', 'NEEDS_REVIEW'],
    });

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

  it('αλλά εγκαταλείπει αν το μήνυμα πεθάνει στη μέση της επανάληψης', async () => {
    const harness = createHarness({
      statusSequence: ['NEEDS_REVIEW', 'FAILED'],
    });

    await harness.pipeline.run('msg-1');

    expect(harness.llm).not.toHaveBeenCalled();
    expect(harness.act).not.toHaveBeenCalled();
  });

  /** Ο έλεγχος μπαίνει όπου κοστίζει — τα φθηνά, τοπικά stages δεν πληρώνουν. */
  it('δεν διαβάζει την εγγραφή πριν από κάθε stage: μία αρχική και δύο έλεγχοι', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    expect(harness.findByMessageId).toHaveBeenCalledTimes(3);
  });

  it('όταν αποφασίσει κανόνας, ο έλεγχος του llm δεν γίνεται καν', async () => {
    const harness = createHarness({ ruleOutcome: RULE_SKIP });

    await harness.pipeline.run('msg-1');

    expect(harness.findByMessageId).toHaveBeenCalledTimes(2);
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

  /**
   * **D33 / T83** — το rerun ζητά φρέσκια κρίση με flag στο payload του job.
   * Το flag ταξιδεύει ως το llm stage μέσα στο context· χωρίς αυτό, το stage
   * θα ξαναδιάβαζε την αποθηκευμένη ταξινόμηση και το rerun θα ήταν no-op.
   */
  it('περνά το forceFreshClassification του job μέσα στο context', async () => {
    const harness = createHarness();
    harness.pipeline.onModuleInit();

    const handler = harness.setPipeline.mock.calls[0][0];
    await handler({
      data: { zohoMessageId: 'msg-1', forceFreshClassification: true },
    } as never);

    expect(harness.llm.mock.calls[0][0].forceFreshClassification).toBe(true);
  });

  it('χωρίς το flag στο job, το context δεν το κουβαλά', async () => {
    const harness = createHarness();
    harness.pipeline.onModuleInit();

    const handler = harness.setPipeline.mock.calls[0][0];
    await handler({ data: { zohoMessageId: 'msg-1' } } as never);

    expect(
      harness.llm.mock.calls[0][0].forceFreshClassification,
    ).toBeUndefined();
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

describe('TriagePipeline — ένα snapshot ρυθμίσεων ανά job (D17, T30)', () => {
  it('διαβάζει τις ρυθμίσεις μία φορά και τις κουβαλά το context σε κάθε stage', async () => {
    const harness = createHarness();

    await harness.pipeline.run('msg-1');

    // Μία ανάγνωση: αλλιώς ένα μήνυμα θα μπορούσε να περάσει το llm stage με
    // το παλιό κατώφλι και το act stage με το νέο — ταξινόμηση που δεν
    // αντιστοιχεί σε καμία ρύθμιση που υπήρξε ποτέ.
    expect(harness.snapshot).toHaveBeenCalledTimes(1);
    expect(harness.normalize.mock.calls[0][0].settings).toBe(SETTINGS);
    expect(harness.rules.mock.calls[0][0].settings).toBe(SETTINGS);
    expect(harness.llm.mock.calls[0][0].settings).toBe(SETTINGS);
    expect(harness.act.mock.calls[0][0].settings).toBe(SETTINGS);
    expect(harness.finalize.mock.calls[0][0].settings).toBe(SETTINGS);
  });

  /**
   * Το κεντρικό test του T30. Το stubbed service θα έδινε **άλλη** τιμή σε
   * δεύτερη κλήση — αν οποιοδήποτε στάδιο διάβαζε ρυθμίσεις μόνο του (αντί
   * από το context), αυτό το test θα το έπιανε.
   *
   * Πριν το T30 το `PipelineContext` δεν είχε καν πεδίο `settings` — αυτό το
   * assertion αποτύγχανε με `undefined !== SETTINGS_V1` (πραγματικό
   * assertion failure, όχι σφάλμα compile, αφού το ts-jest δεν κάνει type
   * check στα specs). Το επιβεβαίωσα κόκκινο πριν γράψω το `ctx.settings`
   * πεδίο στο `pipeline.types.ts` και το wiring στο `triage.pipeline.ts`.
   */
  it('η απόφαση ακολουθεί το πρώτο snapshot ακόμη κι αν το service θα επέστρεφε άλλη τιμή σε δεύτερη κλήση', async () => {
    const SETTINGS_V1 = {
      shadowMode: true,
      marker: 'v1',
    } as unknown as SettingsSnapshot;
    const SETTINGS_V2 = {
      shadowMode: false,
      marker: 'v2',
    } as unknown as SettingsSnapshot;

    const harness = createHarness({
      settingsSequence: [SETTINGS_V1, SETTINGS_V2],
    });

    await harness.pipeline.run('msg-1');

    expect(harness.snapshot).toHaveBeenCalledTimes(1);
    expect(harness.fetch.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.normalize.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.rules.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.llm.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.act.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.finalize.mock.calls[0][0].settings).toBe(SETTINGS_V1);
    expect(harness.act.mock.calls[0][0].settings).not.toBe(SETTINGS_V2);
  });
});

/**
 * Acceptance του T30: κανένα stage δεν κάνει inject τον `SettingsService`.
 * Στατικός, grep-style έλεγχος πάνω στην πηγή — ρητός, χωρίς να χρειάζεται
 * να στηθεί DI για να το αποδείξει.
 */
describe('T30 — κανένα stage δεν κάνει inject τον SettingsService', () => {
  const stageFiles = [
    'fetch-content.stage.ts',
    'normalize.stage.ts',
    'rule.stage.ts',
    'llm.stage.ts',
    'act.stage.ts',
    'finalize.stage.ts',
  ];

  it.each(stageFiles)('%s δεν αναφέρει SettingsService', (file) => {
    const source = readFileSync(join(__dirname, 'stages', file), 'utf8');
    expect(source).not.toContain('SettingsService');
  });
});
