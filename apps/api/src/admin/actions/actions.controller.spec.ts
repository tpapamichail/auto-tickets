import { NotImplementedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { OperatorActionResponse } from '@auto-tickets/shared';

import { AppConfigService } from '../../config/app-config.service';
import { BearerGuard } from '../bearer.guard';
import { ActionsController } from './actions.controller';
import { ActionsService } from './actions.service';

const MESSAGE_ID = 'msg-1';

const RESPONSE = {
  zohoMessageId: MESSAGE_ID,
  status: 'SKIPPED',
  decisionPath: 'OPERATOR',
  action: { action: 'DISMISS', at: '2026-07-31T10:00:00.000Z', outcome: 'OK' },
  operatorActions: [],
} as unknown as OperatorActionResponse;

async function harness() {
  const dismiss = jest.fn().mockResolvedValue(RESPONSE);
  const approve = jest
    .fn()
    .mockRejectedValue(new NotImplementedException('approve'));
  const rerun = jest
    .fn()
    .mockRejectedValue(new NotImplementedException('rerun'));

  const moduleRef = await Test.createTestingModule({
    controllers: [ActionsController],
    providers: [
      { provide: ActionsService, useValue: { dismiss, approve, rerun } },
      BearerGuard,
      { provide: AppConfigService, useValue: { adminBearerToken: 'token' } },
    ],
  }).compile();

  return {
    controller: moduleRef.get(ActionsController),
    dismiss,
    approve,
    rerun,
  };
}

describe('ActionsController', () => {
  it('περνά το zohoMessageId στο dismiss και επιστρέφει την απάντηση αυτούσια', async () => {
    const { controller, dismiss } = await harness();

    await expect(controller.dismiss(MESSAGE_ID)).resolves.toBe(RESPONSE);
    expect(dismiss).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('το approve είναι δηλωμένο και απαντά 501 μέχρι το T82', async () => {
    const { controller, approve } = await harness();

    await expect(controller.approve(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    expect(approve).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('το rerun είναι δηλωμένο και απαντά 501 μέχρι το T83', async () => {
    const { controller, rerun } = await harness();

    await expect(controller.rerun(MESSAGE_ID)).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    expect(rerun).toHaveBeenCalledWith(MESSAGE_ID);
  });
});
