import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { SettingsSnapshot } from '../../config/settings.types';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import type { OperatorActionInput } from '../../persistence/repositories/processed-message.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import { DismissExecutor } from './dismiss.executor';

const MESSAGE_ID = 'msg-1';
const SKIPPED_FOLDER_ID = 'folder-skipped';
const SKIPPED_LABEL_ID = 'label-skipped';

const settings = (overrides: Record<string, unknown> = {}) =>
  ({
    zohoMailSkippedDisposition: 'move',
    zohoMailSkippedFolderId: SKIPPED_FOLDER_ID,
    zohoMailSkippedLabelId: SKIPPED_LABEL_ID,
    ...overrides,
  }) as unknown as SettingsSnapshot;

/** Το έγγραφο όπως το επιστρέφει η ατομική μετάβαση, με ένα ίχνος μέσα. */
function transitioned(overrides: Partial<ProcessedMessage> = {}) {
  return {
    zohoMessageId: MESSAGE_ID,
    status: 'SKIPPED',
    decisionPath: 'OPERATOR',
    operatorActions: [
      {
        action: 'DISMISS',
        at: new Date('2026-07-31T10:00:00.000Z'),
        outcome: 'PENDING',
      },
    ],
    ...overrides,
  } as unknown as ProcessedMessage;
}

async function harness(
  options: {
    transition?: ProcessedMessage | null;
    mail?: Partial<ZohoMailClient>;
  } = {},
) {
  const applyOperatorAction = jest
    .fn<Promise<ProcessedMessage | null>, [OperatorActionInput]>()
    .mockResolvedValue(
      options.transition === undefined ? transitioned() : options.transition,
    );
  const completeOperatorAction = jest.fn().mockResolvedValue(undefined);
  const markStatus = jest.fn().mockResolvedValue(true);

  const mail = {
    applyLabel: jest.fn().mockResolvedValue(undefined),
    moveToFolder: jest.fn().mockResolvedValue(undefined),
    markAsRead: jest.fn().mockResolvedValue(undefined),
    ...options.mail,
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      DismissExecutor,
      {
        provide: ProcessedMessageRepository,
        useValue: { applyOperatorAction, completeOperatorAction, markStatus },
      },
      { provide: ZohoMailClient, useValue: mail },
    ],
  }).compile();

  return {
    executor: moduleRef.get(DismissExecutor),
    applyOperatorAction,
    completeOperatorAction,
    markStatus,
    mail,
  };
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('DismissExecutor — η μετάβαση (D33)', () => {
  it('ζητά NEEDS_REVIEW → SKIPPED με ίχνος DISMISS και decisionPath OPERATOR', async () => {
    const { executor, applyOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID, settings());

    const [input] = applyOperatorAction.mock.calls[0];
    expect(input).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      from: 'NEEDS_REVIEW',
      to: 'SKIPPED',
      action: 'DISMISS',
      patch: { decisionPath: 'OPERATOR' },
    });
  });

  it('επιστρέφει null και δεν αγγίζει το Zoho όταν η μετάβαση δεν έγινε δεκτή', async () => {
    const { executor, mail, completeOperatorAction } = await harness({
      transition: null,
    });

    await expect(executor.execute(MESSAGE_ID, settings())).resolves.toBeNull();

    expect(mail.moveToFolder).not.toHaveBeenCalled();
    expect(mail.applyLabel).not.toHaveBeenCalled();
    expect(mail.markAsRead).not.toHaveBeenCalled();
    expect(completeOperatorAction).not.toHaveBeenCalled();
  });
});

describe('DismissExecutor — η έκβαση των SKIPPED', () => {
  it('εφαρμόζει τη γενική έκβαση των skipped, όχι κανόνα τακτοποίησης (D28)', async () => {
    const { executor, mail } = await harness({
      transition: transitioned({ skippedRuleKey: 'ads' }),
    });

    await executor.execute(MESSAGE_ID, settings());

    expect(mail.moveToFolder).toHaveBeenCalledWith(
      MESSAGE_ID,
      SKIPPED_FOLDER_ID,
    );
  });

  it('κλείνει το ίχνος με OK όταν όλα πέτυχαν', async () => {
    const { executor, completeOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID, settings());

    expect(completeOperatorAction).toHaveBeenCalledWith(MESSAGE_ID, 0, 'OK');
  });

  it('αποτυχία της έκβασης δεν αγγίζει το status — γράφεται στο ίχνος', async () => {
    const { executor, completeOperatorAction, markStatus } = await harness({
      mail: {
        moveToFolder: jest.fn().mockRejectedValue(new Error('boom')),
      },
    });

    const result = await executor.execute(MESSAGE_ID, settings());

    expect(result?.status).toBe('SKIPPED');
    expect(markStatus).not.toHaveBeenCalled();
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'FAILED',
      'MOVE_FAILED',
    );
  });

  it('έκβαση που εκτελέστηκε εν μέρει γράφεται ως PARTIAL', async () => {
    const { executor, completeOperatorAction } = await harness({
      mail: {
        moveToFolder: jest.fn().mockRejectedValue(new Error('boom')),
      },
    });

    await executor.execute(
      MESSAGE_ID,
      settings({
        zohoMailSkippedDisposition: 'both',
      }),
    );

    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'PARTIAL',
      'MOVE_FAILED',
    );
  });
});

describe('DismissExecutor — η απάντηση', () => {
  it('επιστρέφει το νέο status και το ίχνος σε μορφή wire', async () => {
    const { executor } = await harness();

    const result = await executor.execute(MESSAGE_ID, settings());

    expect(result).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      status: 'SKIPPED',
      decisionPath: 'OPERATOR',
    });
    expect(result?.action).toMatchObject({
      action: 'DISMISS',
      at: '2026-07-31T10:00:00.000Z',
      outcome: 'OK',
    });
    expect(result?.operatorActions).toHaveLength(1);
  });
});
