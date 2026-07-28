import { Logger } from '@nestjs/common';

import type { SettingsSnapshot } from '../../config/settings.types';
import { PipelineContext } from '../pipeline.types';
import { NormalizeStage } from './normalize.stage';

function context(): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      threadId: 'thr-1',
      folderId: 'inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν μπαίνω στο cPanel',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
  };
}

function createStage(): NormalizeStage {
  return new NormalizeStage();
}

/**
 * Οι ρυθμίσεις φτάνουν πλέον ως **παράμετρος** — το snapshot το παίρνει η
 * pipeline μία φορά ανά job και το περνά στα stages (D17).
 */
function settings(maxContentChars = 6000): SettingsSnapshot {
  return { maxContentChars } as unknown as SettingsSnapshot;
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('NormalizeStage', () => {
  it('μετατρέπει το HTML σε καθαρό κείμενο στο bodyText', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(
      ctx,
      '<p>Καλησπέρα,</p><p>δεν μπαίνω στο cPanel.</p>',
      settings(),
    );

    expect(ctx.bodyText).toContain('Καλησπέρα');
    expect(ctx.bodyText).toContain('δεν μπαίνω στο cPanel.');
    expect(ctx.bodyText).not.toContain('<p>');
  });

  it('κόβει στο όριο του MAX_CONTENT_CHARS', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, 'α'.repeat(50), settings(10));

    expect(ctx.bodyText).toHaveLength(10);
  });

  it('κρατά το πλήρες κείμενο στο bodyText και το λογοκριμένο στο redactedText', () => {
    const stage = createStage();
    const ctx = context();

    // Ο redactor (T04) απαιτεί διαχωριστικό για σύντομες τιμές — δες
    // `redactor.spec.ts`. Το fixture ακολουθεί το τεκμηριωμένο συμβόλαιό του.
    stage.execute(ctx, 'Ο κωδικός: hunter2 και θέλω βοήθεια.', settings());

    expect(ctx.bodyText).toContain('hunter2');
    expect(ctx.redactedText).not.toContain('hunter2');
    expect(ctx.redactedText).toContain('[REDACTED]');
  });

  it('καταγράφει τα redaction hits ώστε να μετρηθούν χωρίς νέο πέρασμα', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(
      ctx,
      'IBAN GR1601101250000000012300695 και password: hunter2',
      settings(),
    );

    expect(ctx.redactionHits?.length).toBeGreaterThanOrEqual(2);
    expect(ctx.redactionHits?.map((hit) => hit.type)).toContain('iban');
  });

  it('αφήνει κενό κείμενο όταν το σώμα δεν έχει τίποτα αναγνώσιμο', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, '   \n\n   ', settings());

    expect(ctx.bodyText).toBe('');
    expect(ctx.redactedText).toBe('');
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const stage = createStage();

    stage.execute(context(), 'μυστικό περιεχόμενο πελάτη', settings());

    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });

  it('γράφει τουλάχιστον μία γραμμή με το zohoMessageId', () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const stage = createStage();

    stage.execute(context(), 'Γεια σας, θέλω βοήθεια.', settings());

    expect(log).toHaveBeenCalled();
  });
});
