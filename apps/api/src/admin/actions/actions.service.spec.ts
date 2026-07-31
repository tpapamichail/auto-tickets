import {
  ConflictException,
  NotFoundException,
  NotImplementedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { OperatorActionResponse } from '@auto-tickets/shared';

import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import { ActionsService } from './actions.service';
import { DismissExecutor } from './dismiss.executor';

const MESSAGE_ID = 'msg-1';

const RESPONSE = {
  zohoMessageId: MESSAGE_ID,
  status: 'SKIPPED',
  decisionPath: 'OPERATOR',
  action: { action: 'DISMISS', at: '2026-07-31T10:00:00.000Z', outcome: 'OK' },
  operatorActions: [],
} as unknown as OperatorActionResponse;

async function harness(
  options: {
    settings?: Record<string, unknown>;
    dismiss?: OperatorActionResponse | null;
    found?: ProcessedMessage | null;
  } = {},
) {
  // `defineProperties` και όχι spread: το spread **διαβάζει** τους getters,
  // οπότε ένα φθαρμένο snapshot (getter που πετάει) θα έσκαγε στο ίδιο το
  // harness αντί μέσα στον guard που ελέγχεται.
  const snapshotValue = Object.defineProperties(
    { shadowMode: false, deskWritesEnabled: true },
    Object.getOwnPropertyDescriptors(options.settings ?? {}),
  ) as unknown as SettingsSnapshot;

  const snapshot = jest.fn().mockResolvedValue(snapshotValue);

  const execute = jest
    .fn()
    .mockResolvedValue(
      options.dismiss === undefined ? RESPONSE : options.dismiss,
    );

  const findByMessageId = jest
    .fn()
    .mockResolvedValue(options.found === undefined ? null : options.found);

  const moduleRef = await Test.createTestingModule({
    providers: [
      ActionsService,
      { provide: SettingsService, useValue: { snapshot } },
      { provide: DismissExecutor, useValue: { execute } },
      { provide: ProcessedMessageRepository, useValue: { findByMessageId } },
    ],
  }).compile();

  return {
    service: moduleRef.get(ActionsService),
    snapshot,
    execute,
    findByMessageId,
  };
}

describe('ActionsService — dismiss', () => {
  it('εκτελεί το dismiss και επιστρέφει την απάντηση του executor', async () => {
    const { service, execute } = await harness();

    await expect(service.dismiss(MESSAGE_ID)).resolves.toBe(RESPONSE);
    expect(execute).toHaveBeenCalledWith(MESSAGE_ID, expect.anything());
  });

  it('διαβάζει το snapshot ρυθμίσεων **μία** φορά ανά ενέργεια (D17)', async () => {
    const { service, snapshot } = await harness();

    await service.dismiss(MESSAGE_ID);

    expect(snapshot).toHaveBeenCalledTimes(1);
  });
});

describe('ActionsService — τα σκαλιά λειτουργίας δεν παρακάμπτονται (D33)', () => {
  it('shadow mode: 422 με ρητή αιτία, καμία εκτέλεση', async () => {
    const { service, execute } = await harness({
      settings: { shadowMode: true },
    });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('το σώμα του 422 λέει ποιος διακόπτης φταίει', async () => {
    const { service } = await harness({ settings: { shadowMode: true } });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toMatchObject({
      response: { statusCode: 422, reason: 'SHADOW_MODE' },
    });
  });

  it('ρύθμιση που δεν διαβάζεται μετράει ως shadow mode — fail safe', async () => {
    const { service, execute } = await harness({
      settings: {
        get shadowMode(): boolean {
          throw new Error('φθαρμένο snapshot');
        },
      },
    });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('το dismiss **δεν** εξαρτάται από το deskWritesEnabled (D29/D33)', async () => {
    const { service, execute } = await harness({
      settings: { deskWritesEnabled: false },
    });

    await service.dismiss(MESSAGE_ID);

    expect(execute).toHaveBeenCalled();
  });
});

describe('ActionsService — η άρνηση της μετάβασης', () => {
  it('409 με το τρέχον status όταν το μήνυμα δεν είναι πια NEEDS_REVIEW', async () => {
    const { service } = await harness({
      dismiss: null,
      found: { status: 'TICKETED' } as ProcessedMessage,
    });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toMatchObject({
      response: {
        statusCode: 409,
        currentStatus: 'TICKETED',
        requiredStatus: 'NEEDS_REVIEW',
      },
    });
  });

  it('409 και όχι σιωπηλή επιτυχία σε δεύτερο dismiss', async () => {
    const { service } = await harness({
      dismiss: null,
      found: { status: 'SKIPPED' } as ProcessedMessage,
    });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('404 όταν δεν υπάρχει καθόλου τέτοιο μήνυμα', async () => {
    const { service } = await harness({ dismiss: null, found: null });

    await expect(service.dismiss(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ActionsService — approve/rerun (T82/T83)', () => {
  it('το approve απαντά 501 μέχρι να υλοποιηθεί', async () => {
    const { service } = await harness();

    await expect(service.approve(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotImplementedException,
    );
  });

  it('το rerun απαντά 501 μέχρι να υλοποιηθεί', async () => {
    const { service } = await harness();

    await expect(service.rerun(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotImplementedException,
    );
  });
});
