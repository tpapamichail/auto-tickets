import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import type { OperatorActionInput } from '../../persistence/repositories/processed-message.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import {
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from '../../queue/queue.constants';
import { RerunExecutor } from './rerun.executor';

const MESSAGE_ID = 'msg-1';

/**
 * Το έγγραφο **μετά** τη μετάβαση, με `count` γραμμές στο ίχνος — η τελευταία
 * είναι πάντα το `RERUN` που μόλις γράφτηκε (append-only).
 */
function transitioned(count = 1): ProcessedMessage {
  const actions = Array.from({ length: count }, (_, index) => ({
    action: index === count - 1 ? 'RERUN' : 'DISMISS',
    at: new Date('2026-07-31T10:00:00.000Z'),
    outcome: 'PENDING',
  }));

  return {
    zohoMessageId: MESSAGE_ID,
    status: 'CLAIMED',
    decisionPath: 'LLM',
    operatorActions: actions,
  } as unknown as ProcessedMessage;
}

async function harness(
  options: {
    transition?: ProcessedMessage | null;
    addError?: Error;
  } = {},
) {
  const applyOperatorAction = jest
    .fn<Promise<ProcessedMessage | null>, [OperatorActionInput]>()
    .mockResolvedValue(
      options.transition === undefined ? transitioned() : options.transition,
    );
  const completeOperatorAction = jest.fn().mockResolvedValue(undefined);
  const markStatus = jest.fn().mockResolvedValue(true);

  const add = jest.fn<
    Promise<{ id: string }>,
    [string, TriageJobData, { jobId: string }]
  >();

  if (options.addError === undefined) {
    add.mockResolvedValue({ id: 'job-1' });
  } else {
    add.mockRejectedValue(options.addError);
  }

  const moduleRef = await Test.createTestingModule({
    providers: [
      RerunExecutor,
      {
        provide: ProcessedMessageRepository,
        useValue: { applyOperatorAction, completeOperatorAction, markStatus },
      },
      { provide: TRIAGE_QUEUE, useValue: { add } },
    ],
  }).compile();

  return {
    executor: moduleRef.get(RerunExecutor),
    applyOperatorAction,
    completeOperatorAction,
    markStatus,
    add,
  };
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('RerunExecutor — η μετάβαση (D33)', () => {
  it('ζητά NEEDS_REVIEW → CLAIMED με ίχνος RERUN', async () => {
    const { executor, applyOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID);

    const [input] = applyOperatorAction.mock.calls[0];
    expect(input).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      from: 'NEEDS_REVIEW',
      to: 'CLAIMED',
      action: 'RERUN',
    });
  });

  /**
   * Το rerun **δεν** προδικάζει έκβαση: η απόφαση ανήκει στην pipeline που θα
   * τρέξει. Ένα `decisionPath: 'OPERATOR'` εδώ θα έλεγε ότι αποφάσισε άνθρωπος
   * — και θα έμενε γραμμένο ακόμη κι αν το επόμενο πέρασμα έκρινε μόνο του.
   */
  it('δεν γράφει decisionPath OPERATOR — δεν έχει αποφασιστεί τίποτα', async () => {
    const { executor, applyOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID);

    const [input] = applyOperatorAction.mock.calls[0];
    expect(input.patch ?? {}).not.toHaveProperty('decisionPath');
  });

  it('επιστρέφει null και δεν βάζει τίποτα στην ουρά όταν η μετάβαση δεν έγινε δεκτή', async () => {
    const { executor, add, completeOperatorAction } = await harness({
      transition: null,
    });

    await expect(executor.execute(MESSAGE_ID)).resolves.toBeNull();

    expect(add).not.toHaveBeenCalled();
    expect(completeOperatorAction).not.toHaveBeenCalled();
  });
});

describe('RerunExecutor — το job της ουράς (D33)', () => {
  it('βάζει job με φρέσκια κρίση στο payload — αλλιώς το rerun είναι σιωπηλό no-op', async () => {
    const { executor, add } = await harness();

    await executor.execute(MESSAGE_ID);

    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toBe(TRIAGE_QUEUE_NAME);
    expect(add.mock.calls[0][1]).toEqual({
      zohoMessageId: MESSAGE_ID,
      forceFreshClassification: true,
    });
  });

  /**
   * Το BullMQ κάνει dedup στο `jobId` και κρατά τα completed 24 ώρες: με το
   * αρχικό `mail-<id>` το `add` θα αγνοούνταν **χωρίς σφάλμα**.
   */
  it('δίνει jobId με αύξοντα από το μήκος του ίχνους, διαφορετικό από το αρχικό', async () => {
    const { executor, add } = await harness();

    await executor.execute(MESSAGE_ID);

    expect(add.mock.calls[0][2]).toMatchObject({
      jobId: `mail-${MESSAGE_ID}-rerun-1`,
    });
  });

  it('δεύτερος κύκλος rerun παίρνει διαφορετικό jobId από τον πρώτο', async () => {
    const { executor, add } = await harness({ transition: transitioned(2) });

    await executor.execute(MESSAGE_ID);

    expect(add.mock.calls[0][2]).toMatchObject({
      jobId: `mail-${MESSAGE_ID}-rerun-2`,
    });
  });

  it('κλείνει το ίχνος με OK όταν το job μπήκε στην ουρά', async () => {
    const { executor, completeOperatorAction, markStatus } = await harness();

    const result = await executor.execute(MESSAGE_ID);

    expect(completeOperatorAction).toHaveBeenCalledWith(MESSAGE_ID, 0, 'OK');
    expect(markStatus).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      status: 'CLAIMED',
    });
    expect(result?.action).toMatchObject({ action: 'RERUN', outcome: 'OK' });
  });
});

/**
 * Ποτέ μήνυμα παρατημένο `CLAIMED` από ενέργεια χειριστή: ο claim reaper θα το
 * μάζευε, αλλά μετά από ώρα — εδώ ο χειριστής περιμένει απάντηση τώρα.
 */
describe('RerunExecutor — η ουρά που δεν δέχτηκε το job', () => {
  it('γυρίζει το status σε NEEDS_REVIEW και γράφει το σφάλμα στο ίχνος', async () => {
    const { executor, markStatus, completeOperatorAction } = await harness({
      addError: new Error('redis κάτω'),
    });

    await executor.execute(MESSAGE_ID);

    expect(markStatus).toHaveBeenCalledWith(MESSAGE_ID, {
      status: 'NEEDS_REVIEW',
      lastError: 'QUEUE_UNAVAILABLE',
    });
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'FAILED',
      'QUEUE_UNAVAILABLE',
    );
  });

  it('η απάντηση λέει την αλήθεια: NEEDS_REVIEW με ίχνος FAILED', async () => {
    const { executor } = await harness({ addError: new Error('redis κάτω') });

    const result = await executor.execute(MESSAGE_ID);

    expect(result).toMatchObject({ status: 'NEEDS_REVIEW' });
    expect(result?.action).toMatchObject({
      action: 'RERUN',
      outcome: 'FAILED',
      error: 'QUEUE_UNAVAILABLE',
    });
  });
});
