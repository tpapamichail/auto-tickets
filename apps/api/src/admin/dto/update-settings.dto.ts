import type { SettingFieldError } from '@auto-tickets/shared';

import {
  SETTINGS_DEFINITION,
  SETTING_KEYS,
} from '../../config/settings.schema';
import type { SettingKey, Settings } from '../../config/settings.schema';

/**
 * Το σώμα του `PUT /admin/settings` και το **πρώτο** από τα τρία βήματα
 * validation του T31: τύποι και εύρη, με λάθος **ανά πεδίο**.
 *
 * ── Γιατί όχι `settingsSchema.partial()` ────────────────────────────
 * Το `partial()` του zod αφήνει τα `.default()` να ισχύσουν: ένα PUT με ένα
 * μόνο πεδίο θα επέστρεφε **όλες** τις ρυθμίσεις συμπληρωμένες με defaults,
 * και θα τις έγραφε στη βάση. Αποτέλεσμα: κάθε αποθήκευση θα «πάγωνε» είκοσι
 * τιμές ως `db`, σβήνοντας σιωπηλά ό,τι ερχόταν από το `.env` (D17) — δηλαδή
 * ένα PUT στο `shadowMode` θα άλλαζε και το μοντέλο και τα κατώφλια.
 *
 * Γι' αυτό η επικύρωση γίνεται **ανά κλειδί που στάλθηκε**, με το ίδιο zod
 * schema του `SETTINGS_DEFINITION`. Ό,τι δεν στάλθηκε δεν υπάρχει στην έξοδο.
 */

/**
 * Το `SettingFieldError` (κλειδί ρύθμισης + μήνυμα) ζει στο
 * `@auto-tickets/shared` (T41): ταξιδεύει στο `errors` του `400` και το UI το
 * δείχνει δίπλα στο αντίστοιχο πεδίο της φόρμας.
 */
export type { SettingFieldError };

export type ParsedUpdateSettings =
  | {
      readonly ok: true;
      readonly values: Partial<Settings>;
      readonly expectedVersion: number;
    }
  | { readonly ok: false; readonly errors: readonly SettingFieldError[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSettingKey(key: string): key is SettingKey {
  return (SETTING_KEYS as readonly string[]).includes(key);
}

/**
 * Επικυρώνει το σώμα του αιτήματος χωρίς να πετάει: ο controller αποφασίζει
 * τι status κωδικό δίνει. Επιστρέφει **όλα** τα σφάλματα μαζί — το UI τα
 * δείχνει σε μία φορά, αντί ο χρήστης να τα ανακαλύπτει ένα-ένα.
 */
export function parseUpdateSettings(body: unknown): ParsedUpdateSettings {
  const errors: SettingFieldError[] = [];

  if (!isRecord(body)) {
    return {
      ok: false,
      errors: [
        { setting: '(body)', message: 'πρέπει να είναι αντικείμενο JSON' },
      ],
    };
  }

  const expectedVersion = parseExpectedVersion(body.expectedVersion, errors);
  const values = parseValues(body.values, errors);

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    values: values,
    // Το `expectedVersion` είναι εγγυημένα αριθμός εδώ: αλλιώς θα υπήρχε error.
    expectedVersion: expectedVersion as number,
  };
}

/**
 * Το `expectedVersion` είναι **υποχρεωτικό**: χωρίς αυτό δύο ταυτόχρονα PUT
 * θα έγραφαν το ένα πάνω στο άλλο σιωπηλά (optimistic locking, T27).
 */
function parseExpectedVersion(
  raw: unknown,
  errors: SettingFieldError[],
): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    errors.push({
      setting: 'expectedVersion',
      message: 'πρέπει να είναι μη αρνητικός ακέραιος',
    });
    return undefined;
  }
  return raw;
}

function parseValues(
  raw: unknown,
  errors: SettingFieldError[],
): Record<string, unknown> {
  if (!isRecord(raw)) {
    errors.push({
      setting: 'values',
      message: 'πρέπει να είναι αντικείμενο με ρυθμίσεις',
    });
    return {};
  }

  const values: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (!isSettingKey(key)) {
      // Ρητή απόρριψη, όχι σιωπηλή αγνόηση: ένα typo στο κλειδί θα φαινόταν
      // ως επιτυχία που δεν άλλαξε τίποτα.
      errors.push({ setting: key, message: 'δεν είναι γνωστή ρύθμιση' });
      continue;
    }

    if (value === undefined) {
      errors.push({
        setting: key,
        message: 'δεν μπορεί να είναι κενή — παρέλειψε το πεδίο αντί γι᾽ αυτό',
      });
      continue;
    }

    const result = SETTINGS_DEFINITION[key].schema.safeParse(value);
    if (!result.success) {
      for (const issue of result.error.issues) {
        errors.push({ setting: key, message: issue.message });
      }
      continue;
    }

    values[key] = result.data;
  }

  return values;
}
