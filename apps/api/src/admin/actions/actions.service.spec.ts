import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { OperatorActionResponse } from '@auto-tickets/shared';

import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import { ActionsService } from './actions.service';
import {
  ApproveBlockedError,
  ApproveExecutor,
  ApproveUpstreamError,
} from './approve.executor';
import { DismissExecutor } from './dismiss.executor';
import { RerunExecutor } from './rerun.executor';

const MESSAGE_ID = 'msg-1';

const RESPONSE = {
  zohoMessageId: MESSAGE_ID,
  status: 'SKIPPED',
  decisionPath: 'OPERATOR',
  action: { action: 'DISMISS', at: '2026-07-31T10:00:00.000Z', outcome: 'OK' },
  operatorActions: [],
} as unknown as OperatorActionResponse;

const APPROVE_RESPONSE = {
  zohoMessageId: MESSAGE_ID,
  status: 'TICKETED',
  decisionPath: 'OPERATOR',
  action: { action: 'APPROVE', at: '2026-07-31T10:00:00.000Z', outcome: 'OK' },
  operatorActions: [],
} as unknown as OperatorActionResponse;

const RERUN_RESPONSE = {
  zohoMessageId: MESSAGE_ID,
  status: 'CLAIMED',
  decisionPath: 'LLM',
  action: { action: 'RERUN', at: '2026-07-31T10:00:00.000Z', outcome: 'OK' },
  operatorActions: [],
} as unknown as OperatorActionResponse;

async function harness(
  options: {
    settings?: Record<string, unknown>;
    dismiss?: OperatorActionResponse | null;
    approve?: OperatorActionResponse | null;
    approveError?: Error;
    rerun?: OperatorActionResponse | null;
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

  const approveExecute =
    options.approveError === undefined
      ? jest
          .fn()
          .mockResolvedValue(
            options.approve === undefined ? APPROVE_RESPONSE : options.approve,
          )
      : jest.fn().mockRejectedValue(options.approveError);

  const rerunExecute = jest
    .fn()
    .mockResolvedValue(
      options.rerun === undefined ? RERUN_RESPONSE : options.rerun,
    );

  const findByMessageId = jest
    .fn()
    .mockResolvedValue(options.found === undefined ? null : options.found);

  const moduleRef = await Test.createTestingModule({
    providers: [
      ActionsService,
      { provide: SettingsService, useValue: { snapshot } },
      { provide: DismissExecutor, useValue: { execute } },
      { provide: ApproveExecutor, useValue: { execute: approveExecute } },
      { provide: RerunExecutor, useValue: { execute: rerunExecute } },
      { provide: ProcessedMessageRepository, useValue: { findByMessageId } },
    ],
  }).compile();

  return {
    service: moduleRef.get(ActionsService),
    snapshot,
    execute,
    approveExecute,
    rerunExecute,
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

describe('ActionsService — approve (T82)', () => {
  it('εκτελεί το approve με το snapshot και το σώμα του αιτήματος', async () => {
    const { service, approveExecute } = await harness();

    await expect(
      service.approve(MESSAGE_ID, { category: 'hosting' }),
    ).resolves.toBe(APPROVE_RESPONSE);

    expect(approveExecute).toHaveBeenCalledWith(MESSAGE_ID, expect.anything(), {
      category: 'hosting',
    });
  });

  it('διαβάζει το snapshot ρυθμίσεων **μία** φορά ανά ενέργεια (D17)', async () => {
    const { service, snapshot } = await harness();

    await service.approve(MESSAGE_ID, {});

    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it('shadow mode: 422 με αιτία SHADOW_MODE, καμία εκτέλεση', async () => {
    const { service, approveExecute } = await harness({
      settings: { shadowMode: true },
    });

    await expect(service.approve(MESSAGE_ID, {})).rejects.toMatchObject({
      response: { statusCode: 422, reason: 'SHADOW_MODE' },
    });
    expect(approveExecute).not.toHaveBeenCalled();
  });

  /**
   * Το δεύτερο σκαλί του D29: το Desk μένει άθικτο. Το approve **γράφει** στο
   * Desk, οπότε δεν εκτελείται — σε αντίθεση με το dismiss.
   */
  it('deskWritesEnabled: false → 422 με αιτία, καμία εκτέλεση', async () => {
    const { service, approveExecute } = await harness({
      settings: { deskWritesEnabled: false },
    });

    await expect(service.approve(MESSAGE_ID, {})).rejects.toMatchObject({
      response: { statusCode: 422, reason: 'DESK_WRITES_DISABLED' },
    });
    expect(approveExecute).not.toHaveBeenCalled();
  });

  it('409 όταν η μετάβαση δεν έγινε δεκτή, 404 όταν δεν υπάρχει μήνυμα', async () => {
    const conflict = await harness({
      approve: null,
      found: { status: 'TICKETED' } as ProcessedMessage,
    });

    await expect(
      conflict.service.approve(MESSAGE_ID, {}),
    ).rejects.toMatchObject({
      response: { statusCode: 409, currentStatus: 'TICKETED' },
    });

    const missing = await harness({ approve: null, found: null });

    await expect(
      missing.service.approve(MESSAGE_ID, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('ελλιπές αίτημα → 422 με τα πεδία που πρέπει να ζητήσει το UI', async () => {
    const { service } = await harness({
      approveError: new ApproveBlockedError(
        'CLASSIFICATION_REQUIRED',
        'λείπουν πεδία',
        ['category', 'priorityKey'],
      ),
    });

    await expect(service.approve(MESSAGE_ID, {})).rejects.toMatchObject({
      response: {
        statusCode: 422,
        reason: 'CLASSIFICATION_REQUIRED',
        missing: ['category', 'priorityKey'],
      },
    });
  });

  it('άγνωστο key → 422, όχι νέο NEEDS_REVIEW (D20/D31)', async () => {
    const { service } = await harness({
      approveError: new ApproveBlockedError(
        'UNKNOWN_DEPARTMENT',
        'άγνωστο τμήμα',
      ),
    });

    await expect(service.approve(MESSAGE_ID, {})).rejects.toMatchObject({
      response: { statusCode: 422, reason: 'UNKNOWN_DEPARTMENT' },
    });
  });

  it('εξωτερικό σύστημα που δεν απάντησε → 502 με αιτία', async () => {
    const { service } = await harness({
      approveError: new ApproveUpstreamError(
        'MAIL_UNAVAILABLE',
        'το μήνυμα δεν διαβάστηκε',
      ),
    });

    const failure = service.approve(MESSAGE_ID, {});

    await expect(failure).rejects.toBeInstanceOf(BadGatewayException);
    await expect(failure).rejects.toMatchObject({
      response: { statusCode: 502, reason: 'MAIL_UNAVAILABLE' },
    });
  });

  it('σώμα με άγνωστη κατηγορία απορρίπτεται πριν αγγίξει τίποτα', async () => {
    const { service, approveExecute, snapshot } = await harness();

    await expect(
      service.approve(MESSAGE_ID, { category: 'δεν-υπάρχει' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(snapshot).not.toHaveBeenCalled();
    expect(approveExecute).not.toHaveBeenCalled();
  });

  it('κενό σώμα είναι έγκυρο αίτημα — τα πάντα από την κρίση του μοντέλου', async () => {
    const { service, approveExecute } = await harness();

    await service.approve(MESSAGE_ID, undefined);

    expect(approveExecute).toHaveBeenCalledWith(
      MESSAGE_ID,
      expect.anything(),
      {},
    );
  });
});

describe('ActionsService — rerun (D33)', () => {
  it('εκτελεί το rerun και επιστρέφει την απάντηση του executor', async () => {
    const { service, rerunExecute } = await harness();

    await expect(service.rerun(MESSAGE_ID)).resolves.toBe(RERUN_RESPONSE);
    expect(rerunExecute).toHaveBeenCalledWith(MESSAGE_ID);
  });

  /**
   * **Κανένας guard λειτουργίας** (D33): το rerun δεν γράφει τίποτα προς τα
   * έξω το ίδιο — η pipeline θα εφαρμόσει ό,τι επιτρέπει το τρέχον σκαλί του
   * D29, όπως για κάθε άλλο μήνυμα.
   */
  it('επιτρέπεται και σε shadow mode', async () => {
    const { service, rerunExecute } = await harness({
      settings: { shadowMode: true },
    });

    await expect(service.rerun(MESSAGE_ID)).resolves.toBe(RERUN_RESPONSE);
    expect(rerunExecute).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('επιτρέπεται και με κλειστές τις εγγραφές προς το Desk', async () => {
    const { service, rerunExecute } = await harness({
      settings: { deskWritesEnabled: false },
    });

    await service.rerun(MESSAGE_ID);

    expect(rerunExecute).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('μετάβαση που δεν έγινε δεκτή σε υπαρκτό μήνυμα → 409 με το status', async () => {
    const { service } = await harness({
      rerun: null,
      found: { status: 'TICKETED' } as ProcessedMessage,
    });

    const failure = service.rerun(MESSAGE_ID);

    await expect(failure).rejects.toBeInstanceOf(ConflictException);
    await expect(failure).rejects.toMatchObject({
      response: { statusCode: 409, currentStatus: 'TICKETED' },
    });
  });

  it('μετάβαση που δεν έγινε δεκτή σε ανύπαρκτο μήνυμα → 404', async () => {
    const { service } = await harness({ rerun: null, found: null });

    await expect(service.rerun(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
