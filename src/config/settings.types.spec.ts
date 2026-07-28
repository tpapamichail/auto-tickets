import type { SettingsSnapshot } from './settings.types';
import {
  MissingSettingError,
  isConfigured,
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
