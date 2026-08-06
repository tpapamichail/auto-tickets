import { Logger } from '@nestjs/common';

import { Classification } from '../../classification/llm/classification.schema';
import type { SettingsSnapshot } from '../../config/settings.types';
import { MetricsService } from '../../metrics/metrics.service';
import {
  ProcessedMessageRepository,
  StatusPatch,
} from '../../persistence/repositories/processed-message.repository';
import {
  Decision,
  NEEDS_REVIEW_REASONS,
  PipelineContext,
  SKIP_REASONS,
} from '../pipeline.types';
import { ActResult, ActStage, DispositionResult } from './act.stage';
import { DecisionOutcome } from './decide.stage';
import { FinalizeStage } from './finalize.stage';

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

const CREATE_TICKET: Decision = {
  kind: 'CREATE_TICKET',
  classification: CLASSIFICATION,
};

/** Το snapshot που η pipeline κουβαλά μέσα στο context (D17, T30). */
const SETTINGS = { shadowMode: false } as unknown as SettingsSnapshot;

function context(): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      folderId: 'inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν μπαίνω στο cPanel',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    settings: SETTINGS,
    threadId: 'thr-1',
    bodyText: 'Το μυστικό περιεχόμενο του πελάτη',
  };
}

/**
 * Το `ActResult` όπως το γράφουν τα tests: το `deskWritesEnabled` (D29) είναι
 * υποχρεωτικό στο συμβόλαιο — το finalize δεν επιτρέπεται να μαντεύει — αλλά
 * εδώ προεπιλέγεται σε `true`, ώστε όποιο test δεν μιλά για τη δοκιμαστική
 * λειτουργία να μη χρειάζεται να τη δηλώνει.
 */
type ActResultInput = Omit<ActResult, 'deskWritesEnabled'> &
  Partial<Pick<ActResult, 'deskWritesEnabled'>>;

interface Harness {
  stage: FinalizeStage;
  /** Wrapper — υπάρχει για συμμετρία με τα άλλα stages· δεν αλλάζει το ctx. */
  execute: (
    ctx: PipelineContext,
    outcome: DecisionOutcome,
    actResult: ActResultInput,
  ) => Promise<void>;
  markStatus: jest.Mock<Promise<boolean>, [string, StatusPatch]>;
  disposeOf: jest.Mock<Promise<DispositionResult>, [PipelineContext, Decision]>;
  recordMessage: jest.Mock<void, [string, string, boolean]>;
  order: string[];
}

function createHarness(
  disposition: DispositionResult = {
    applied: ['move'],
    folderId: 'folder-skipped',
  },
): Harness {
  const order: string[] = [];

  const markStatus = jest.fn<Promise<boolean>, [string, StatusPatch]>(() => {
    order.push('markStatus');
    return Promise.resolve(true);
  });

  const disposeOf = jest.fn<
    Promise<DispositionResult>,
    [PipelineContext, Decision]
  >(() => {
    order.push('disposeOf');
    return Promise.resolve(disposition);
  });

  const recordMessage = jest.fn<void, [string, string, boolean]>();

  const stage = new FinalizeStage(
    { markStatus } as unknown as ProcessedMessageRepository,
    { disposeOf } as unknown as ActStage,
    { recordMessage } as unknown as MetricsService,
  );

  return {
    stage,
    execute: (ctx, decisionOutcome, actResult) =>
      stage.execute(ctx, decisionOutcome, {
        deskWritesEnabled: true,
        ...actResult,
      }),
    markStatus,
    disposeOf,
    recordMessage,
    order,
  };
}

const outcome = (decision: Decision): DecisionOutcome => ({
  decision,
  decisionPath: decision.kind === 'CREATE_TICKET' ? 'LLM' : 'RULE',
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('FinalizeStage — εγγραφή στο processed_messages', () => {
  it('γράφει TICKETED με το ticket id όταν δημιουργήθηκε ticket', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
    });

    expect(harness.markStatus).toHaveBeenCalledWith('msg-1', {
      status: 'TICKETED',
      decisionPath: 'LLM',
      decision: CLASSIFICATION,
      // Ρητό `null`: ό,τι δεν είναι SKIP με κανόνα καθαρίζει το πεδίο (D28).
      skippedRuleKey: null,
      // Ίδια σύμβαση για τον λόγο (D37): το ticket δεν έχει λόγο.
      decisionReason: null,
      decisionDetail: null,
      deskTicketId: 'ticket-99',
      shadowMode: false,
      // D29 — ό,τι είπε το act stage, αυτούσιο.
      deskWritesEnabled: true,
      lastError: null,
      zohoThreadId: 'thr-1',
    });
  });

  it('γράφει APPENDED όταν το σχόλιο μπήκε σε υπάρχον ticket', async () => {
    const harness = createHarness();
    const decision: Decision = {
      kind: 'APPEND_TO_TICKET',
      deskTicketId: 'ticket-42',
    };

    await harness.execute(
      context(),
      { decision, decisionPath: 'THREAD_MATCH' },
      { executed: true, deskTicketId: 'ticket-42' },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'APPENDED',
      decisionPath: 'THREAD_MATCH',
      deskTicketId: 'ticket-42',
      decision: null,
    });
  });

  it('γράφει SKIPPED για απόρριψη κανόνα', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'AUTO_SUBMITTED' }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'SKIPPED',
      deskTicketId: null,
    });
  });

  /**
   * D28 — το «γιατί αυτό το email πήγε εκεί» απαντιέται από τη Mongo, όχι από
   * τα logs. Γράφεται ό,τι **αποφασίστηκε**, πριν και ανεξάρτητα από το αν η
   * έκβαση πέτυχε.
   */
  it('γράφει το κλειδί του κανόνα τακτοποίησης όταν το SKIP το κουβαλά', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({
        kind: 'SKIP',
        reason: 'NOT_SUPPORT_REQUEST',
        skippedRuleKey: 'ads',
      }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'SKIPPED',
      skippedRuleKey: 'ads',
    });
  });

  it('γράφει το κλειδί ακόμη κι όταν η έκβαση δεν εκτελέστηκε καθόλου', async () => {
    const harness = createHarness({
      applied: [],
      warnings: ['FOLDER_NOT_CONFIGURED'],
    });

    await harness.execute(
      context(),
      outcome({
        kind: 'SKIP',
        reason: 'NOT_SUPPORT_REQUEST',
        skippedRuleKey: 'ads',
      }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      skippedRuleKey: 'ads',
    });
  });

  /** Ρητό `null`, ώστε replay να μην κληρονομεί κλειδί προηγούμενης απόπειρας. */
  it.each([
    ['SKIP χωρίς κανόνα', { kind: 'SKIP', reason: 'AUTO_SUBMITTED' }],
    [
      'CREATE_TICKET',
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
    ],
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
  ] as const)(
    'καθαρίζει το κλειδί με ρητό null σε %s',
    async (_case, decision) => {
      const harness = createHarness();

      await harness.execute(context(), outcome(decision), { executed: true });

      expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
        skippedRuleKey: null,
      });
    },
  );

  it('γράφει NEEDS_REVIEW για απόφαση ανθρώπινης κρίσης', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      {
        decision: { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' },
        decisionPath: 'LLM',
      },
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'NEEDS_REVIEW',
    });
  });
});

/**
 * D37 — ο λόγος της απόφασης παύει να ζει μόνο στα logs. Το finalize τον
 * γράφει στο `processed_messages` για κάθε `SKIP` και κάθε `NEEDS_REVIEW`,
 * με ρητό `null` παντού αλλού (ίδια σύμβαση με `decision`/`skippedRuleKey`:
 * μια επανάληψη δεν κληρονομεί τον λόγο προηγούμενης απόπειρας).
 */
describe('FinalizeStage — decisionReason / decisionDetail (D37)', () => {
  it('γράφει τον λόγο και τη διάγνωση ενός SKIP', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({
        kind: 'SKIP',
        reason: 'AUTO_SUBMITTED',
        detail: 'precedence',
      }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'SKIPPED',
      decisionReason: 'AUTO_SUBMITTED',
      decisionDetail: 'precedence',
    });
  });

  it('γράφει τον λόγο ενός NEEDS_REVIEW με decisionDetail null όταν δεν υπάρχει διάγνωση', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({ kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'NEEDS_REVIEW',
      decisionReason: 'LOW_CONFIDENCE',
      decisionDetail: null,
    });
  });

  /** Ρητό `null` — ποτέ `undefined`, ποτέ κατάλοιπο προηγούμενης απόπειρας. */
  it.each([
    ['CREATE_TICKET', CREATE_TICKET],
    [
      'APPEND_TO_TICKET',
      { kind: 'APPEND_TO_TICKET', deskTicketId: 'ticket-42' },
    ],
  ] as const)(
    'καθαρίζει και τα δύο πεδία με ρητό null σε %s',
    async (_case, decision) => {
      const harness = createHarness();

      await harness.execute(context(), outcome(decision), { executed: true });

      const patch = harness.markStatus.mock.calls[0][1];
      expect(patch.decisionReason).toBeNull();
      expect(patch.decisionDetail).toBeNull();
    },
  );

  /**
   * Σε shadow mode η αλήθεια είναι τι **θα** γινόταν: ο λόγος διαβάζεται από
   * το `wouldBe` του act stage, όχι από το `outcome.decision`.
   */
  it('γράφει τον λόγο του wouldBe σε shadow mode', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: false,
      wouldBe: { kind: 'SKIP', reason: 'DROP_SENDER', detail: 'dropSenders' },
    });

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      shadowMode: true,
      decisionReason: 'DROP_SENDER',
      decisionDetail: 'dropSenders',
    });
  });

  /** Η εγγύηση του D37: κάθε κωδικός του closed enum γράφεται ως έχει. */
  it.each(SKIP_REASONS)(
    'γράφει τον κωδικό SKIP %s αυτούσιο',
    async (reason) => {
      const harness = createHarness();

      await harness.execute(context(), outcome({ kind: 'SKIP', reason }), {
        executed: true,
      });

      expect(harness.markStatus.mock.calls[0][1].decisionReason).toBe(reason);
    },
  );

  it.each(NEEDS_REVIEW_REASONS)(
    'γράφει τον κωδικό NEEDS_REVIEW %s αυτούσιο',
    async (reason) => {
      const harness = createHarness();

      await harness.execute(
        context(),
        outcome({ kind: 'NEEDS_REVIEW', reason }),
        { executed: true },
      );

      expect(harness.markStatus.mock.calls[0][1].decisionReason).toBe(reason);
    },
  );

  /**
   * Το πεδίο **δεν φιλτράρει τίποτα**: περνά αυτούσιο ό,τι έδωσε η pipeline.
   * Η εγγύηση «ποτέ περιεχόμενο email» επιβάλλεται στην πηγή κάθε `detail`
   * (κανόνες και `parseClassification`) — εδώ τεκμηριώνεται ότι το finalize
   * δεν κόβει, δεν συντομεύει και δεν μεταφράζει.
   */
  it.each([
    'schema_miss confidence',
    'Precedence: bulk',
    'x-autoreply',
    'llmDepartmentConfidenceThreshold',
  ])('περνά το detail «%s» αυτούσιο στο decisionDetail', async (detail) => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({ kind: 'NEEDS_REVIEW', reason: 'LLM_INVALID_OUTPUT', detail }),
      { executed: true },
    );

    expect(harness.markStatus.mock.calls[0][1].decisionDetail).toBe(detail);
  });
});

/**
 * D29 — το ρητό ίχνος ότι το μήνυμα έτρεξε με κλειστές τις εγγραφές προς το
 * Desk. Η πηγή είναι **μόνο** το `actResult`: το finalize δεν διαβάζει
 * ρυθμίσεις μόνο του (δες το σχόλιο του βήματος 2 στο αρχείο του stage).
 */
describe('FinalizeStage — deskWritesEnabled', () => {
  it.each([[true], [false]])(
    'γράφει στη Mongo την τιμή %s που του έδωσε το act stage',
    async (deskWritesEnabled) => {
      const harness = createHarness();

      await harness.execute(context(), outcome(CREATE_TICKET), {
        executed: true,
        deskWritesEnabled,
      });

      expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
        deskWritesEnabled,
      });
    },
  );

  /**
   * Το status **δεν** επηρεάζεται: ένα μήνυμα που θα γινόταν ticket γράφεται
   * `TICKETED`. Ότι δεν υπάρχει ticket id το λέει το νέο πεδίο, όχι μια
   * τέταρτη τιμή status.
   */
  it('κρατά TICKETED με κενό ticket id όταν οι εγγραφές ήταν κλειστές', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskWritesEnabled: false,
      warnings: ['DESK_WRITES_DISABLED'],
    });

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'TICKETED',
      deskTicketId: null,
      deskWritesEnabled: false,
      // Δεν είναι shadow: το Zoho Mail όντως άλλαξε.
      shadowMode: false,
    });
  });

  /**
   * Το `shadowMode` παραμένει **αποκλειστικά** `!executed` — η νέα ρύθμιση δεν
   * του δίνει δεύτερη πηγή.
   */
  it('κρατά το shadowMode δεμένο μόνο με το executed', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: false,
      wouldBe: CREATE_TICKET,
      deskWritesEnabled: true,
    });

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      shadowMode: true,
      deskWritesEnabled: true,
    });
  });
});

describe('FinalizeStage — shadow mode', () => {
  it('γράφει shadowMode true και το status που θα έμπαινε', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: false,
      wouldBe: CREATE_TICKET,
    });

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'TICKETED',
      shadowMode: true,
      deskTicketId: null,
    });
  });

  it('γράφει shadowMode false όταν η ενέργεια εκτελέστηκε πραγματικά', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
    });

    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      shadowMode: false,
    });
  });
});

describe('FinalizeStage — σειρά Mongo → έκβαση', () => {
  it('γράφει πρώτα στο Mongo και μετακινεί το email μετά', async () => {
    const harness = createHarness();

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
      { executed: true },
    );

    expect(harness.order).toEqual(['markStatus', 'disposeOf']);
  });

  it('δεν μετακινεί το email όταν αποτύχει η εγγραφή στο Mongo', async () => {
    const harness = createHarness();
    harness.markStatus.mockRejectedValue(new Error('mongo κάτω'));

    await expect(
      harness.execute(
        context(),
        outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
        { executed: true },
      ),
    ).rejects.toThrow('mongo κάτω');

    expect(harness.disposeOf).not.toHaveBeenCalled();
  });

  it('κρατά το status που γράφτηκε όταν αποτύχει η μετακίνηση', async () => {
    const harness = createHarness({ applied: [], warnings: ['MOVE_FAILED'] });

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
      { executed: true },
    );

    expect(harness.markStatus).toHaveBeenCalledTimes(1);
    expect(harness.markStatus.mock.calls[0][1]).toMatchObject({
      status: 'SKIPPED',
    });
  });

  it('λογάρει warn — όχι error — όταν αποτύχει η μετακίνηση', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const error = jest.spyOn(Logger.prototype, 'error');
    const harness = createHarness({ applied: [], warnings: ['MOVE_FAILED'] });

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
      { executed: true },
    );

    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('msg-1');
    expect(error).not.toHaveBeenCalled();
  });

  it('λογάρει ότι η μετακίνηση έγινε αλλά το mark-as-read απέτυχε', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const harness = createHarness({
      applied: ['move'],
      folderId: 'folder-skipped',
      warnings: ['MARK_READ_FAILED'],
    });

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
      { executed: true },
    );

    expect(warn).toHaveBeenCalled();
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('msg-1');
    expect(message).toContain('MARK_READ_FAILED');
    expect(message).not.toContain('δεν έγινε');
  });

  it('δεν αφήνει την εξαίρεση της μετακίνησης να ακυρώσει το finalize', async () => {
    const harness = createHarness();
    harness.disposeOf.mockRejectedValue(new Error('zoho κάτω'));

    await expect(
      harness.execute(
        context(),
        outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
        { executed: true },
      ),
    ).resolves.toBeUndefined();
  });
});

/**
 * Το δεύτερο σκέλος του διχτυού: όταν το repository αρνηθεί τη μετάβαση (π.χ.
 * `SKIPPED` πάνω σε μήνυμα που περιμένει ανθρώπινη κρίση), το email δεν
 * επιτρέπεται να φύγει από το inbox. Αλλιώς το αίτημα αρχειοθετείται σιωπηλά
 * ενώ η Mongo λέει κάτι εντελώς άλλο.
 */
describe('FinalizeStage — μπλοκαρισμένη μετάβαση status', () => {
  const blocked = (): Harness => {
    const harness = createHarness();
    harness.markStatus.mockResolvedValue(false);
    return harness;
  };

  it('δεν μετακινεί το email όταν το status δεν γράφτηκε', async () => {
    const harness = blocked();

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' }),
      { executed: true },
    );

    expect(harness.disposeOf).not.toHaveBeenCalled();
  });

  it('δεν μετρά ως επεξεργασμένο μήνυμα που δεν γράφτηκε', async () => {
    const harness = blocked();

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' }),
      { executed: true },
    );

    expect(harness.recordMessage).not.toHaveBeenCalled();
  });

  it('λογάρει warn με το zohoMessageId — ποτέ σιωπηλά', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const harness = blocked();

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' }),
      { executed: true },
    );

    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('msg-1');
  });

  it('δεν πετά: η επανάληψη δεν θα άλλαζε τίποτα και το μήνυμα είναι ήδη ορατό', async () => {
    const harness = blocked();

    await expect(
      harness.execute(
        context(),
        outcome({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' }),
        { executed: true },
      ),
    ).resolves.toBeUndefined();
  });
});

/**
 * D24 (T51) — η έκβαση δεν είναι πια πάντα μετακίνηση. Η γραμμή του finalize
 * είναι το μόνο σημείο όπου φαίνεται τι έγινε τελικά με το μήνυμα· χωρίς αυτό
 * ένα `label` και ένα `move` διαβάζονται ολόιδια στα logs.
 */
describe('FinalizeStage — η γραμμή του log λέει ποια έκβαση εκτελέστηκε', () => {
  const cases = [
    ['μετακίνηση', { applied: ['move'], folderId: 'folder-skipped' }],
    ['ετικέτα', { applied: ['label'], labelId: 'label-skipped' }],
    [
      'και τα δύο',
      {
        applied: ['label', 'move'],
        folderId: 'folder-skipped',
        labelId: 'label-skipped',
      },
    ],
    ['καμία', { applied: [] }],
  ] as const satisfies readonly (readonly [string, DispositionResult])[];

  it.each(cases)('λέει «%s»', async (expected, disposition) => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const harness = createHarness(disposition);

    await harness.execute(
      context(),
      outcome({ kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }),
      { executed: true },
    );

    expect(log).toHaveBeenCalled();
    expect(String(log.mock.calls[0][0])).toContain(expected);
  });

  /**
   * Σε `both` μπορούν να αποτύχουν και τα δύο σκέλη ανεξάρτητα — και τα δύο
   * warnings πρέπει να φτάσουν στη γραμμή, δίπλα σε όσα έφερε το act stage.
   */
  it('δείχνει τα warnings της έκβασης μαζί με αυτά του act', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const harness = createHarness({
      applied: [],
      warnings: ['LABEL_FAILED', 'MOVE_FAILED'],
    });

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
      warnings: ['TAG_ASSOCIATE_FAILED'],
    });

    const line = String(log.mock.calls[0][0]);
    expect(line).toContain('TAG_ASSOCIATE_FAILED');
    expect(line).toContain('LABEL_FAILED');
    expect(line).toContain('MOVE_FAILED');
  });
});

describe('FinalizeStage — μετρικές και logs', () => {
  it('μετρά το μήνυμα με απόφαση, μονοπάτι και shadow mode', async () => {
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: false,
      wouldBe: CREATE_TICKET,
    });

    expect(harness.recordMessage).toHaveBeenCalledWith(
      'CREATE_TICKET',
      'LLM',
      true,
    );
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const harness = createHarness();

    await harness.execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
    });

    expect(log).toHaveBeenCalled();
    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });

  /**
   * Το claim δεν ξέρει το νήμα — το Zoho δεν δίνει threadId. Χωρίς αυτή την
   * εγγραφή το `processed_messages.zohoThreadId` θα έμενε για πάντα κενό.
   */
  it('γράφει το threadId που βρήκε το fetch stage', async () => {
    const { execute, markStatus } = createHarness();

    await execute(context(), outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
    });

    expect(markStatus).toHaveBeenCalledWith(
      'msg-1',
      expect.objectContaining({ zohoThreadId: 'thr-1' }),
    );
  });

  it('γράφει null όταν το threadId λείπει, αντί για undefined', async () => {
    const { execute, markStatus } = createHarness();
    const ctx = context();
    delete ctx.threadId;

    await execute(ctx, outcome(CREATE_TICKET), {
      executed: true,
      deskTicketId: 'ticket-99',
    });

    expect(markStatus).toHaveBeenCalledWith(
      'msg-1',
      expect.objectContaining({ zohoThreadId: null }),
    );
  });
});
