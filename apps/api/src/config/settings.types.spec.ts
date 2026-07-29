import type { SettingsSnapshot, SettingsValues } from './settings.types';
import {
  MissingSettingError,
  describeMissingDispositionTarget,
  dispositionOf,
  isConfigured,
  missingDispositionTargets,
  missingRequiredKeys,
  requireSetting,
} from './settings.types';
import { REQUIRED_SETTINGS } from './settings.schema';

function snapshot(values: Record<string, unknown>): SettingsSnapshot {
  return values as unknown as SettingsSnapshot;
}

/** Snapshot με κάθε υποχρεωτική ρύθμιση συμπληρωμένη. */
function configured(overrides: Record<string, unknown> = {}): SettingsSnapshot {
  return snapshot({
    ...Object.fromEntries(REQUIRED_SETTINGS.map((key) => [key, `${key}-1`])),
    ...overrides,
  });
}

describe('missingRequiredKeys', () => {
  it('επιστρέφει κενή λίστα όταν όλες οι υποχρεωτικές έχουν τιμή', () => {
    expect(missingRequiredKeys(configured())).toEqual([]);
  });

  it('θεωρεί απούσα τη ρύθμιση που λείπει', () => {
    const values = configured();
    delete (values as unknown as Record<string, unknown>).zohoDeskOrgId;

    expect(missingRequiredKeys(values)).toEqual(['zohoDeskOrgId']);
  });

  /**
   * Κενό folder ID στο Zoho είναι χειρότερο από απουσία: γίνεται κλήση που
   * αποτυγχάνει — ή, χειρότερα, πετυχαίνει αλλού.
   */
  it('θεωρεί απούσα και τη ρύθμιση που είναι κενό ή μόνο κενά', () => {
    expect(missingRequiredKeys(configured({ zohoMailAccountId: '' }))).toEqual([
      'zohoMailAccountId',
    ]);
    expect(
      missingRequiredKeys(configured({ zohoMailAccountId: '   ' })),
    ).toEqual(['zohoMailAccountId']);
  });
});

describe('isConfigured', () => {
  it('είναι true μόνο όταν καμία υποχρεωτική ρύθμιση δεν λείπει', () => {
    expect(isConfigured(configured())).toBe(true);
    expect(isConfigured(configured({ openRouterModel: '' }))).toBe(false);
  });
});

/**
 * D24: μία πηγή αλήθειας για το «τι απαιτεί η κάθε έκβαση». Την καλούν και το
 * readiness gate και το validation του PUT — δύο απαντήσεις στην ίδια ερώτηση
 * θα σήμαιναν ρύθμιση που περνά το PUT και κλειδώνει το gate.
 */
describe('missingDispositionTargets', () => {
  /** Οι τρεις εκβάσεις ρυθμισμένες σε `move`, με φακέλους στη θέση τους. */
  function values(overrides: Record<string, unknown> = {}): SettingsValues {
    return {
      zohoMailReviewFolderId: 'F-review',
      zohoMailTicketedFolderId: 'F-ticketed',
      zohoMailSkippedFolderId: 'F-skipped',
      ...overrides,
    } as unknown as SettingsValues;
  }

  it('χωρίς ρητό disposition ισχύει το move — φάκελοι, όχι ετικέτες', () => {
    expect(missingDispositionTargets(values())).toEqual([]);
  });

  it('move χωρίς φάκελο λείπει, ανά έκβαση', () => {
    expect(
      missingDispositionTargets(values({ zohoMailReviewFolderId: undefined })),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewFolderId' }]);

    expect(
      missingDispositionTargets(values({ zohoMailSkippedFolderId: undefined })),
    ).toEqual([{ outcome: 'skipped', key: 'zohoMailSkippedFolderId' }]);
  });

  it('label χωρίς ετικέτα λείπει — και ο φάκελος παύει να απαιτείται', () => {
    expect(
      missingDispositionTargets(
        values({
          zohoMailReviewDisposition: 'label',
          zohoMailReviewFolderId: undefined,
        }),
      ),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewLabelId' }]);
  });

  it('label με ετικέτα δεν ζητά τίποτε άλλο', () => {
    expect(
      missingDispositionTargets(
        values({
          zohoMailTicketedDisposition: 'label',
          zohoMailTicketedFolderId: undefined,
          zohoMailTicketedLabelId: 'LBL-1',
        }),
      ),
    ).toEqual([]);
  });

  it('both με μόνο φάκελο ζητά την ετικέτα', () => {
    expect(
      missingDispositionTargets(values({ zohoMailReviewDisposition: 'both' })),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewLabelId' }]);
  });

  it('both με μόνο ετικέτα ζητά τον φάκελο', () => {
    expect(
      missingDispositionTargets(
        values({
          zohoMailReviewDisposition: 'both',
          zohoMailReviewFolderId: '',
          zohoMailReviewLabelId: 'LBL-1',
        }),
      ),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewFolderId' }]);
  });

  it('both χωρίς κανένα από τα δύο δίνει δύο εγγραφές', () => {
    expect(
      missingDispositionTargets(
        values({
          zohoMailSkippedDisposition: 'both',
          zohoMailSkippedFolderId: undefined,
        }),
      ),
    ).toEqual([
      { outcome: 'skipped', key: 'zohoMailSkippedFolderId' },
      { outcome: 'skipped', key: 'zohoMailSkippedLabelId' },
    ]);
  });

  /** Ίδια σύμβαση με το `folderId()` του act stage: κενό id δεν στέλνεται ποτέ. */
  it.each([
    ['κενό', ''],
    ['μόνο κενά', '   '],
  ])('%s string μετρά ως απόν', (_case, value) => {
    expect(
      missingDispositionTargets(values({ zohoMailReviewFolderId: value })),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewFolderId' }]);

    expect(
      missingDispositionTargets(
        values({
          zohoMailReviewDisposition: 'label',
          zohoMailReviewLabelId: value,
        }),
      ),
    ).toEqual([{ outcome: 'review', key: 'zohoMailReviewLabelId' }]);
  });

  it('αναφέρει κάθε έκβαση που λείπει, όχι μόνο την πρώτη', () => {
    expect(
      missingDispositionTargets(
        values({
          zohoMailReviewFolderId: undefined,
          zohoMailTicketedDisposition: 'label',
          zohoMailSkippedFolderId: '',
        }),
      ),
    ).toEqual([
      { outcome: 'review', key: 'zohoMailReviewFolderId' },
      { outcome: 'ticketed', key: 'zohoMailTicketedLabelId' },
      { outcome: 'skipped', key: 'zohoMailSkippedFolderId' },
    ]);
  });

  it('το μήνυμα ονομάζει την έκβαση, τη ρύθμιση και τη μεταβλητή του env', () => {
    const detail = describeMissingDispositionTarget(
      values({
        zohoMailReviewDisposition: 'label',
        zohoMailReviewLabelId: undefined,
      }),
      { outcome: 'review', key: 'zohoMailReviewLabelId' },
    );

    expect(detail).toContain('ανθρώπινο έλεγχο');
    expect(detail).toContain('zohoMailReviewLabelId');
    expect(detail).toContain('ZOHO_MAIL_REVIEW_LABEL_ID');
  });
});

describe('dispositionOf', () => {
  it('χωρίς ρητή τιμή ισχύει το move — καμία αλλαγή συμπεριφοράς (D24)', () => {
    expect(dispositionOf({}, 'review')).toBe('move');
    expect(dispositionOf({}, 'ticketed')).toBe('move');
    expect(dispositionOf({}, 'skipped')).toBe('move');
  });

  it('επιστρέφει τη ρητή τιμή', () => {
    expect(
      dispositionOf(
        { zohoMailReviewDisposition: 'label' } as unknown as SettingsValues,
        'review',
      ),
    ).toBe('label');
  });

  /** Fail-safe: άγνωστη τιμή σημαίνει τη συμπεριφορά του D16, όχι σιωπή. */
  it('άγνωστη τιμή πέφτει στο move', () => {
    expect(
      dispositionOf(
        {
          zohoMailReviewDisposition: 'αρχειοθέτηση',
        } as unknown as SettingsValues,
        'review',
      ),
    ).toBe('move');
  });
});

describe('requireSetting', () => {
  it('επιστρέφει την τιμή όταν υπάρχει', () => {
    expect(
      requireSetting({ zohoDeskOrgId: '919565358' }, 'zohoDeskOrgId'),
    ).toBe('919565358');
  });

  it('πετά MissingSettingError που ονομάζει ρύθμιση και μεταβλητή env', () => {
    expect(() => requireSetting({}, 'zohoDeskOrgId')).toThrow(
      MissingSettingError,
    );
    expect(() => requireSetting({}, 'zohoDeskOrgId')).toThrow(
      /zohoDeskOrgId.*ZOHO_DESK_ORG_ID/s,
    );
  });

  it('πετά και για κενή τιμή — ποτέ κενό id προς το Zoho', () => {
    expect(() =>
      requireSetting({ zohoMailAccountId: '  ' }, 'zohoMailAccountId'),
    ).toThrow(MissingSettingError);
  });

  it('κρατά το κλειδί της ρύθμισης πάνω στο σφάλμα, για διάγνωση', () => {
    try {
      requireSetting({}, 'openRouterModel');
      throw new Error('έπρεπε να είχε σκάσει');
    } catch (error) {
      expect(error).toBeInstanceOf(MissingSettingError);
      expect((error as MissingSettingError).setting).toBe('openRouterModel');
    }
  });
});
