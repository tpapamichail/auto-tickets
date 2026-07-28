import { Logger } from '@nestjs/common';

import type { SettingsSnapshot } from '../../config/settings.types';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import { PipelineContext } from '../pipeline.types';
import { FetchContentStage } from './fetch-content.stage';

// Το `FetchContentStage` δεν διαβάζει καθόλου το `ctx.settings` — μόνο
// `getContent`/`getOriginalMessage` του Zoho client. Το πεδίο είναι εδώ μόνο
// επειδή το T30 το έκανε υποχρεωτικό στο `PipelineContext`.
const SETTINGS = {} as unknown as SettingsSnapshot;

const RAW_MESSAGE = [
  'Received: from mx.example.com',
  'From: Μαρία <maria@example.com>',
  'Auto-Submitted: auto-replied',
  'Precedence:',
  '\tbulk',
  'Subject: Out of office',
  '',
  'Λείπω σε άδεια.',
].join('\r\n');

interface MailMocks {
  getContent: jest.Mock<Promise<string>, [string, string]>;
  getOriginalMessage: jest.Mock<Promise<string>, [string]>;
}

function context(): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      folderId: 'inbox',
      fromAddress: 'maria@example.com',
      subject: 'Out of office',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    settings: SETTINGS,
  };
}

function createStage(overrides: Partial<MailMocks> = {}): {
  stage: FetchContentStage;
  mail: MailMocks;
} {
  const mail: MailMocks = {
    getContent: jest.fn<Promise<string>, [string, string]>(() =>
      Promise.resolve('<p>Γεια σας</p>'),
    ),
    getOriginalMessage: jest.fn<Promise<string>, [string]>(() =>
      Promise.resolve(RAW_MESSAGE),
    ),
    ...overrides,
  };

  return {
    stage: new FetchContentStage(mail as unknown as ZohoMailClient),
    mail,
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

describe('FetchContentStage', () => {
  it('επιστρέφει το σώμα του μηνύματος από το Zoho Mail', async () => {
    const { stage, mail } = createStage();

    const content = await stage.execute(context());

    expect(mail.getContent).toHaveBeenCalledWith('msg-1', 'inbox');
    expect(content).toBe('<p>Γεια σας</p>');
  });

  it('γεμίζει τα rawHeaders από το raw RFC822 του originalmessage', async () => {
    const { stage } = createStage();
    const ctx = context();

    await stage.execute(ctx);

    expect(ctx.rawHeaders).toMatchObject({
      'auto-submitted': 'auto-replied',
      // folded header — η συνέχεια της γραμμής ενώνεται με την προηγούμενη
      precedence: 'bulk',
      from: 'Μαρία <maria@example.com>',
    });
  });

  it('δεν βάζει το σώμα του μηνύματος μέσα στα headers', async () => {
    const { stage } = createStage();
    const ctx = context();

    await stage.execute(ctx);

    expect(JSON.stringify(ctx.rawHeaders)).not.toContain('Λείπω σε άδεια');
  });

  it('αφήνει τα rawHeaders undefined όταν αποτύχει το originalmessage', async () => {
    const { stage } = createStage({
      getOriginalMessage: jest.fn().mockRejectedValue(new Error('zoho κάτω')),
    });
    const ctx = context();

    await stage.execute(ctx);

    expect(ctx.rawHeaders).toBeUndefined();
  });

  it('επιστρέφει κανονικά το σώμα ακόμη κι αν αποτύχει το originalmessage', async () => {
    const { stage } = createStage({
      getOriginalMessage: jest.fn().mockRejectedValue(new Error('zoho κάτω')),
    });

    await expect(stage.execute(context())).resolves.toBe('<p>Γεια σας</p>');
  });

  it('προειδοποιεί με warn — όχι error — όταν λείπουν τα headers', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const error = jest.spyOn(Logger.prototype, 'error');
    const { stage } = createStage({
      getOriginalMessage: jest.fn().mockRejectedValue(new Error('zoho κάτω')),
    });

    await stage.execute(context());

    expect(warn).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('msg-1');
  });

  it('αφήνει την αποτυχία του σώματος να ανέβει — είναι μοιραία', async () => {
    const { stage } = createStage({
      getContent: jest.fn().mockRejectedValue(new Error('zoho κάτω')),
    });

    await expect(stage.execute(context())).rejects.toThrow('zoho κάτω');
  });

  it('βγάζει το threadId από τα headers — το Zoho δεν το δίνει', async () => {
    const { stage } = createStage({
      getOriginalMessage: jest
        .fn()
        .mockResolvedValue(
          ['References: <root@a.com> <second@b.com>', '', 'σώμα'].join('\r\n'),
        ),
    });
    const ctx = context();

    await stage.execute(ctx);

    expect(ctx.threadId).toBe('root@a.com');
  });

  it('πέφτει στο messageId του Zoho όταν λείπουν τα headers', async () => {
    const { stage } = createStage({
      getOriginalMessage: jest.fn().mockRejectedValue(new Error('zoho κάτω')),
    });
    const ctx = context();

    await stage.execute(ctx);

    // Ποτέ κενό: κενό threadId θα ένωνε άσχετες συζητήσεις στο rule #3.
    expect(ctx.threadId).toBe('msg-1');
  });

  it('πέφτει στο messageId όταν το email δεν έχει κανένα message id header', async () => {
    const { stage } = createStage({
      getOriginalMessage: jest
        .fn()
        .mockResolvedValue(['Subject: χωρίς ids', '', 'σώμα'].join('\r\n')),
    });
    const ctx = context();

    await stage.execute(ctx);

    expect(ctx.threadId).toBe('msg-1');
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const { stage } = createStage({
      getContent: jest.fn().mockResolvedValue('<p>μυστικό περιεχόμενο</p>'),
    });

    await stage.execute(context());

    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });
});
