import type { SettingsSnapshot } from '../config/settings.types';
import {
  applyDisposition,
  dispositionPlanFor,
  type DispositionLog,
  type DispositionPlan,
  type MailDispositionClient,
} from './disposition-applier';

const MESSAGE_ID = 'msg-1';
const FOLDER_ID = 'folder-1';
const LABEL_ID = 'label-1';

/** Χαλαρή υπογραφή επίτηδες: κάποια mocks αγνοούν τα ορίσματα. */
type MailMock = jest.Mock<Promise<void>, string[]>;

/**
 * Ο ψεύτικος client κρατά τη **σειρά** των κλήσεων, όχι μόνο το πλήθος: η
 * σειρά «ετικέτα πριν από μετακίνηση» είναι απαίτηση του D24 και ένα
 * `toHaveBeenCalled` δεν την ελέγχει.
 *
 * Τα mocks εκτίθενται και **δίπλα** στο αντικείμενο, ως ιδιότητες: ένα
 * `expect(mail.moveToFolder)` θα ήταν αναφορά σε unbound method του interface.
 */
function mailClient(
  overrides: {
    applyLabel?: MailMock;
    moveToFolder?: MailMock;
    markAsRead?: MailMock;
  } = {},
): {
  mail: MailDispositionClient;
  calls: string[];
  applyLabel: MailMock;
  moveToFolder: MailMock;
  markAsRead: MailMock;
} {
  const calls: string[] = [];

  const applyLabel: MailMock =
    overrides.applyLabel ??
    jest.fn((_messageId: string, labelId: string) => {
      calls.push(`applyLabel:${labelId}`);
      return Promise.resolve();
    });

  const moveToFolder: MailMock =
    overrides.moveToFolder ??
    jest.fn((_messageId: string, folderId: string) => {
      calls.push(`moveToFolder:${folderId}`);
      return Promise.resolve();
    });

  const markAsRead: MailMock =
    overrides.markAsRead ??
    jest.fn(() => {
      calls.push('markAsRead');
      return Promise.resolve();
    });

  return {
    mail: { applyLabel, moveToFolder, markAsRead },
    calls,
    applyLabel,
    moveToFolder,
    markAsRead,
  };
}

function silentLog(): DispositionLog {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function plan(overrides: Partial<DispositionPlan> = {}): DispositionPlan {
  return {
    name: 'skipped',
    disposition: 'move',
    folderId: FOLDER_ID,
    labelId: LABEL_ID,
    markAsRead: 'after-move',
    ...overrides,
  };
}

function apply(
  mail: MailDispositionClient,
  planOverrides: Partial<DispositionPlan> = {},
  log: DispositionLog = silentLog(),
) {
  return applyDisposition({
    mail,
    messageId: MESSAGE_ID,
    plan: plan(planOverrides),
    log,
  });
}

describe('applyDisposition — μετακίνηση (D24, disposition move)', () => {
  it('μετακινεί στον φάκελο του plan και το αναφέρει στο applied', async () => {
    const client = mailClient();

    const result = await apply(client.mail, { disposition: 'move' });

    expect(client.moveToFolder).toHaveBeenCalledWith(MESSAGE_ID, FOLDER_ID);
    expect(result.applied).toEqual(['move']);
    expect(result.folderId).toBe(FOLDER_ID);
    expect(result.warnings).toBeUndefined();
  });

  it('δεν καλεί ποτέ το Zoho με κενό folderId — warning και τέλος', async () => {
    const client = mailClient();

    const result = await apply(client.mail, {
      disposition: 'move',
      folderId: null,
    });

    expect(client.moveToFolder).not.toHaveBeenCalled();
    expect(result.applied).toEqual([]);
    expect(result.warnings).toEqual(['FOLDER_NOT_CONFIGURED']);
  });

  it('αποτυχία της μετακίνησης δεν πετάει — warning MOVE_FAILED', async () => {
    const client = mailClient({
      moveToFolder: jest.fn(() => Promise.reject(new Error('boom'))),
    });

    const result = await apply(client.mail, { disposition: 'move' });

    expect(result.applied).toEqual([]);
    expect(result.warnings).toEqual(['MOVE_FAILED']);
  });
});

describe('applyDisposition — ετικέτα πριν από μετακίνηση (D24)', () => {
  it('σε both μπαίνει πρώτα η ετικέτα και μετά γίνεται η μετακίνηση', async () => {
    const client = mailClient();

    const result = await apply(client.mail, { disposition: 'both' });

    expect(client.calls.slice(0, 2)).toEqual([
      `applyLabel:${LABEL_ID}`,
      `moveToFolder:${FOLDER_ID}`,
    ]);
    expect(result.applied).toEqual(['label', 'move']);
  });

  it('σε label δεν μετακινεί τίποτα', async () => {
    const client = mailClient();

    const result = await apply(client.mail, { disposition: 'label' });

    expect(client.applyLabel).toHaveBeenCalledWith(MESSAGE_ID, LABEL_ID);
    expect(client.moveToFolder).not.toHaveBeenCalled();
    expect(result.applied).toEqual(['label']);
    expect(result.labelId).toBe(LABEL_ID);
  });

  it('αποτυχία της ετικέτας δεν ακυρώνει τη μετακίνηση', async () => {
    const client = mailClient({
      applyLabel: jest.fn(() => Promise.reject(new Error('boom'))),
    });

    const result = await apply(client.mail, { disposition: 'both' });

    expect(client.moveToFolder).toHaveBeenCalledWith(MESSAGE_ID, FOLDER_ID);
    expect(result.applied).toEqual(['move']);
    expect(result.warnings).toEqual(['LABEL_FAILED']);
  });

  it('ετικέτα που δεν έχει ρυθμιστεί δεν στέλνεται ποτέ κενή', async () => {
    const client = mailClient();

    const result = await apply(client.mail, {
      disposition: 'label',
      labelId: null,
    });

    expect(client.applyLabel).not.toHaveBeenCalled();
    expect(result.warnings).toEqual(['LABEL_NOT_CONFIGURED']);
  });
});

describe('applyDisposition — σήμανση διαβασμένου', () => {
  it('after-move: σημαίνει μόνο μετά από επιτυχή μετακίνηση', async () => {
    const client = mailClient();

    await apply(client.mail, { disposition: 'move', markAsRead: 'after-move' });

    expect(client.calls).toEqual([`moveToFolder:${FOLDER_ID}`, 'markAsRead']);
  });

  it('after-move: καμία σήμανση όταν η μετακίνηση απέτυχε', async () => {
    const client = mailClient({
      moveToFolder: jest.fn(() => Promise.reject(new Error('boom'))),
    });

    await apply(client.mail, { disposition: 'move', markAsRead: 'after-move' });

    expect(client.markAsRead).not.toHaveBeenCalled();
  });

  it('after-move: καμία σήμανση σε σκέτη ετικέτα (D24)', async () => {
    const client = mailClient();

    await apply(client.mail, {
      disposition: 'label',
      markAsRead: 'after-move',
    });

    expect(client.markAsRead).not.toHaveBeenCalled();
  });

  it('αποτυχία της σήμανσης αφήνει τη μετακίνηση επιτυχημένη', async () => {
    const client = mailClient({
      markAsRead: jest.fn(() => Promise.reject(new Error('boom'))),
    });

    const result = await apply(client.mail, { disposition: 'move' });

    expect(result.applied).toEqual(['move']);
    expect(result.warnings).toEqual(['MARK_READ_FAILED']);
  });

  it('when-complete: σημαίνει σε σκέτη ετικέτα, αν όλα τα σκέλη πέτυχαν (D28)', async () => {
    const client = mailClient();

    await apply(client.mail, {
      disposition: 'label',
      markAsRead: 'when-complete',
    });

    expect(client.markAsRead).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('when-complete: καμία σήμανση όταν ένα σκέλος απέτυχε', async () => {
    const client = mailClient({
      moveToFolder: jest.fn(() => Promise.reject(new Error('boom'))),
    });

    await apply(client.mail, {
      disposition: 'both',
      markAsRead: 'when-complete',
    });

    expect(client.markAsRead).not.toHaveBeenCalled();
  });

  it('never: καμία σήμανση ό,τι κι αν πέτυχε', async () => {
    const client = mailClient();

    await apply(client.mail, { disposition: 'both', markAsRead: 'never' });

    expect(client.markAsRead).not.toHaveBeenCalled();
  });
});

describe('dispositionPlanFor — οι στόχοι μιας έκβασης από τις ρυθμίσεις (D24)', () => {
  const settings = {
    zohoMailSkippedDisposition: 'both',
    zohoMailSkippedFolderId: 'folder-skipped',
    zohoMailSkippedLabelId: 'label-skipped',
  } as unknown as SettingsSnapshot;

  it('διαβάζει disposition, φάκελο και ετικέτα της έκβασης', () => {
    expect(dispositionPlanFor('skipped', settings)).toEqual({
      name: 'skipped',
      disposition: 'both',
      folderId: 'folder-skipped',
      labelId: 'label-skipped',
      markAsRead: 'after-move',
    });
  });

  it('κενό ή whitespace id μετρά ως απόν', () => {
    const blank = {
      zohoMailSkippedDisposition: 'move',
      zohoMailSkippedFolderId: '   ',
    } as unknown as SettingsSnapshot;

    expect(dispositionPlanFor('skipped', blank).folderId).toBeNull();
  });

  it('disposition που δεν διαβάζεται σημαίνει move, όχι «καμία ενέργεια»', () => {
    const onUnreadable = jest.fn();
    const broken = {
      get zohoMailSkippedDisposition(): string {
        throw new Error('φθαρμένο snapshot');
      },
    } as unknown as SettingsSnapshot;

    const result = dispositionPlanFor('skipped', broken, onUnreadable);

    expect(result.disposition).toBe('move');
    expect(onUnreadable).toHaveBeenCalled();
  });
});
