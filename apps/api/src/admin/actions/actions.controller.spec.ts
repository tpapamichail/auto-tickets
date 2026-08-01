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

async function harness() {
  const dismiss = jest.fn().mockResolvedValue(RESPONSE);
  const approve = jest.fn().mockResolvedValue(APPROVE_RESPONSE);
  const rerun = jest.fn().mockResolvedValue(RERUN_RESPONSE);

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

  it('περνά στο approve το zohoMessageId **και** το σώμα του αιτήματος', async () => {
    const { controller, approve } = await harness();

    await expect(
      controller.approve(MESSAGE_ID, { category: 'hosting' }),
    ).resolves.toBe(APPROVE_RESPONSE);
    expect(approve).toHaveBeenCalledWith(MESSAGE_ID, { category: 'hosting' });
  });

  /**
   * `POST` χωρίς σώμα είναι έγκυρο αίτημα (D33): «ενέκρινε ό,τι έκρινε το
   * μοντέλο». Ο controller δεν το ερμηνεύει — το προωθεί όπως ήρθε.
   */
  it('προωθεί και το κενό σώμα, χωρίς να το ερμηνεύσει', async () => {
    const { controller, approve } = await harness();

    await controller.approve(MESSAGE_ID, undefined);

    expect(approve).toHaveBeenCalledWith(MESSAGE_ID, undefined);
  });

  it('περνά το zohoMessageId στο rerun και επιστρέφει την απάντηση αυτούσια', async () => {
    const { controller, rerun } = await harness();

    await expect(controller.rerun(MESSAGE_ID)).resolves.toBe(RERUN_RESPONSE);
    expect(rerun).toHaveBeenCalledWith(MESSAGE_ID);
  });
});
