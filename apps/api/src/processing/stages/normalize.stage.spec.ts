import { Logger } from '@nestjs/common';

import type { SettingsSnapshot } from '../../config/settings.types';
import { PipelineContext } from '../pipeline.types';
import { NormalizeStage } from './normalize.stage';

/**
 * Οι ρυθμίσεις ταξιδεύουν πλέον **μέσα** στο context (D17, T30) — το
 * `maxContentChars` έρχεται από `ctx.settings`, όχι από τρίτη παράμετρο.
 */
function settings(maxContentChars = 6000): SettingsSnapshot {
  return { maxContentChars } as unknown as SettingsSnapshot;
}

function context(maxContentChars = 6000): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      folderId: 'inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν μπαίνω στο cPanel',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    threadId: 'thr-1',
    settings: settings(maxContentChars),
  };
}

function createStage(): NormalizeStage {
  return new NormalizeStage();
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

    stage.execute(ctx, '<p>Καλησπέρα,</p><p>δεν μπαίνω στο cPanel.</p>');

    expect(ctx.bodyText).toContain('Καλησπέρα');
    expect(ctx.bodyText).toContain('δεν μπαίνω στο cPanel.');
    expect(ctx.bodyText).not.toContain('<p>');
  });

  it('κόβει στο όριο του MAX_CONTENT_CHARS', () => {
    const stage = createStage();
    const ctx = context(10);

    stage.execute(ctx, 'α'.repeat(50));

    expect(ctx.bodyText).toHaveLength(10);
  });

  it('κρατά το πλήρες κείμενο στο bodyText και το λογοκριμένο στο redactedText', () => {
    const stage = createStage();
    const ctx = context();

    // Ο redactor (T04) απαιτεί διαχωριστικό για σύντομες τιμές — δες
    // `redactor.spec.ts`. Το fixture ακολουθεί το τεκμηριωμένο συμβόλαιό του.
    stage.execute(ctx, 'Ο κωδικός: hunter2 και θέλω βοήθεια.');

    expect(ctx.bodyText).toContain('hunter2');
    expect(ctx.redactedText).not.toContain('hunter2');
    expect(ctx.redactedText).toContain('[SECRET_1]');
  });

  it('καταγράφει τα redaction hits ώστε να μετρηθούν χωρίς νέο πέρασμα', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(
      ctx,
      'IBAN GR1601101250000000012300695 και password: hunter2',
    );

    expect(ctx.redactionHits?.length).toBeGreaterThanOrEqual(2);
    expect(ctx.redactionHits?.map((hit) => hit.type)).toContain('iban');
  });

  it('αφήνει κενό κείμενο όταν το σώμα δεν έχει τίποτα αναγνώσιμο', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, '   \n\n   ');

    expect(ctx.bodyText).toBe('');
    expect(ctx.redactedText).toBe('');
  });

  it('δεν γράφει ποτέ περιεχόμενο email στα logs', () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const stage = createStage();

    stage.execute(context(), 'μυστικό περιεχόμενο πελάτη');

    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('μυστικό περιεχόμενο');
      expect(JSON.stringify(call)).toContain('msg-1');
    }
  });

  it('γράφει τουλάχιστον μία γραμμή με το zohoMessageId', () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const stage = createStage();

    stage.execute(context(), 'Γεια σας, θέλω βοήθεια.');

    expect(log).toHaveBeenCalled();
  });

  it('διαβάζει το maxContentChars μόνο από ctx.settings (D17, T30)', () => {
    const stage = createStage();
    const ctx = context(4);

    stage.execute(ctx, 'ολόκληρη η πρόταση');

    expect(ctx.bodyText).toHaveLength(4);
  });
});

/** Private key block: ο πιο σκληρός λόγος fail-closed του redactor (T59). */
const KEY_BLOCK = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ab',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

describe('NormalizeStage — το subject λογοκρίνεται και αυτό', () => {
  it('γράφει το λογοκριμένο θέμα στο redactedSubject', () => {
    const stage = createStage();
    const ctx = context();
    ctx.summary = { ...ctx.summary, subject: 'Re: κωδικός cPanel: hunter2' };

    stage.execute(ctx, 'Καλησπέρα, θέλω βοήθεια.');

    expect(ctx.redactedSubject).toBe('Re: κωδικός cPanel: [SECRET_1]');
    expect(ctx.redactedSubject).not.toContain('hunter2');
  });

  it('δεν περνά το θέμα από το normalize — ένα header δεν έχει HTML ούτε quotes', () => {
    const stage = createStage();
    const ctx = context();
    ctx.summary = {
      ...ctx.summary,
      subject: 'Re: <b>πρόβλημα</b> με το panel',
    };

    stage.execute(ctx, 'Καλησπέρα.');

    expect(ctx.redactedSubject).toBe('Re: <b>πρόβλημα</b> με το panel');
  });

  it('δεν αφήνει κωδικό να περάσει επειδή ο αποστολέας έγραψε ο ίδιος [SECRET_1]', () => {
    const stage = createStage();
    const ctx = context();
    ctx.summary = {
      ...ctx.summary,
      subject: 'Re: κωδικός cPanel: [SECRET_1]hunter2A!',
    };

    stage.execute(ctx, 'Καλησπέρα, θέλω βοήθεια.');

    expect(ctx.redactedSubject).not.toContain('hunter2A!');
  });

  it('δεν επηρεάζεται το θέμα από το truncate του σώματος', () => {
    const stage = createStage();
    const ctx = context(4);
    ctx.summary = { ...ctx.summary, subject: 'Πολύ μεγάλο θέμα μηνύματος' };

    stage.execute(ctx, 'ολόκληρη η πρόταση');

    expect(ctx.redactedSubject).toBe('Πολύ μεγάλο θέμα μηνύματος');
  });
});

describe('NormalizeStage — fail-closed', () => {
  it('θέτει redactionBlock και αφήνει τα redacted πεδία undefined όταν μπλοκάρει το σώμα', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, `Το κλειδί μου:\n${KEY_BLOCK}`);

    expect(ctx.redactionBlock).toBe('PRIVATE_KEY');
    expect(ctx.redactedText).toBeUndefined();
    expect(ctx.redactedSubject).toBeUndefined();
  });

  it('μπλοκάρει ολόκληρο το μήνυμα όταν μπλοκάρει μόνο το θέμα — δεν στέλνουμε το μισό', () => {
    const stage = createStage();
    const ctx = context();
    // Θέμα αντιγραμμένο από log με τρία διακριτά provider tokens — το σώμα
    // είναι αθώο, οπότε ο μόνος λόγος αποκλεισμού έρχεται από το θέμα.
    ctx.summary = {
      ...ctx.summary,
      subject:
        'Re: AKIAIOSFODNN7EXAMPLE ghp_abcdefghijklmnopqrstuvwx sk-ant-abcdefghijklmnopqrstuvwx',
    };

    stage.execute(ctx, 'Καλησπέρα, θέλω βοήθεια.');

    expect(ctx.redactionBlock).toBe('MULTIPLE_SECRETS');
    expect(ctx.redactedText).toBeUndefined();
    expect(ctx.redactedSubject).toBeUndefined();
  });

  it('γράφει το πλήρες κείμενο στο bodyText ακόμη και σε blocked', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, `Το κλειδί μου:\n${KEY_BLOCK}`);

    expect(ctx.bodyText).toContain('BEGIN RSA PRIVATE KEY');
  });

  it('κρατά τα hits και σε blocked, για μετρικές και για το tag (D6)', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, `Το κλειδί μου:\n${KEY_BLOCK}`);

    expect(ctx.redactionHits?.map((hit) => hit.type)).toContain('key-block');
  });

  it('αφήνει το redactionBlock undefined όταν όλα περνούν', () => {
    const stage = createStage();
    const ctx = context();

    stage.execute(ctx, 'Καλησπέρα, θέλω μια προσφορά.');

    expect(ctx.redactionBlock).toBeUndefined();
    expect(ctx.redactedText).toBe('Καλησπέρα, θέλω μια προσφορά.');
  });

  it('γράφει verdict και blockReason στο log, χωρίς κανένα κείμενο', () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const stage = createStage();

    stage.execute(context(), `Το κλειδί μου:\n${KEY_BLOCK}`);

    const line = JSON.stringify(log.mock.calls);
    expect(line).toContain('verdict=blocked');
    expect(line).toContain('blockReason=PRIVATE_KEY');
    expect(line).not.toContain('MIIEpAIBAAKCAQEA');
  });
});

describe('NormalizeStage — NFC/NFD', () => {
  it('παράγει ίδιο redacted αποτέλεσμα για NFC και NFD είσοδο', () => {
    const raw = 'Ο κωδικός: hunter2 — ευχαριστώ πολύ για την απάντησή σας.';
    const nfc = context();
    const nfd = context();

    createStage().execute(nfc, raw.normalize('NFC'));
    createStage().execute(nfd, raw.normalize('NFD'));

    expect(nfd.redactedText).toBe(nfc.redactedText);
    expect(nfd.redactionHits).toEqual(nfc.redactionHits);
  });
});
