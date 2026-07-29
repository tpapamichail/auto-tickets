import type { SettingSource } from '@auto-sales/shared';

import {
  REQUIRED_SETTINGS,
  SETTINGS_DEFINITION,
  type SettingKey,
  type Settings,
} from './settings.schema';

/**
 * Οι τύποι του `SettingsService` (T28).
 *
 * Ζουν σε δικό τους αρχείο ώστε να τους βλέπουν οι καταναλωτές —stages,
 * clients, guards— χωρίς να κάνουν import τον ίδιο τον service (και μαζί του
 * τη Mongo). Ένα stage χρειάζεται τον **τύπο** του snapshot, όχι τον τρόπο
 * που παράγεται.
 */

/**
 * Από ποιο σκαλί της αλυσίδας του D17 ήρθε η τιμή — ο τύπος ζει στο
 * `@auto-sales/shared` (T41), γιατί ταξιδεύει στο `resolvedFrom` του
 * `GET /admin/settings`.
 *
 * Το `'default'` σημαίνει «ούτε από τη βάση ούτε από το env» — δηλαδή ισχύει
 * το default του `SETTINGS_DEFINITION`. Για τις `REQUIRED_SETTINGS`, που εξ
 * ορισμού δεν έχουν default, το ίδιο `'default'` συνυπάρχει με **απούσα**
 * τιμή· ποια από τις δύο περιπτώσεις είναι το λέει το `missingRequired()`.
 */
export type { SettingSource };

/**
 * Τα κλειδιά που το `SETTINGS_DEFINITION` δηλώνει `required: true`, ως
 * **τύπος**. Το `REQUIRED_SETTINGS` είναι η τιμή τους σε χρόνο εκτέλεσης, αλλά
 * το `Array.filter` σβήνει τους literal τύπους — χωρίς αυτό το mapped type ο
 * compiler δεν θα ήξερε ποια κλειδιά μπορεί να λείπουν.
 */
export type RequiredSettingKey = {
  [K in SettingKey]: (typeof SETTINGS_DEFINITION)[K]['required'] extends true
    ? K
    : never;
}[SettingKey];

/**
 * Οι τιμές ενός snapshot: όλα τα κλειδιά, αλλά τα υποχρεωτικά **προαιρετικά**.
 *
 * Το `Settings` του T26 δηλώνει τα `REQUIRED_SETTINGS` ως μη-προαιρετικά
 * `string`, όμως μετά το D18 η εφαρμογή σηκώνεται και χωρίς αυτά. Ένα snapshot
 * που τα υπόσχεται ενώ λείπουν θα ήταν ψέμα στον compiler, και θα εκδηλωνόταν
 * ως κλήση προς το Zoho με κενό folder ID.
 */
export type SettingsValues = Omit<Settings, RequiredSettingKey> &
  Partial<Pick<Settings, RequiredSettingKey>>;

/** Ό,τι επιστρέφει **πάντα** ο service: πλήρες, immutable, ποτέ partial. */
export type SettingsSnapshot = Readonly<SettingsValues> & {
  /** Το version του `app_settings`· `0` όταν δεν έχει γραφτεί ποτέ τίποτα. */
  readonly version: number;
  /**
   * Από πού ήρθε κάθε τιμή — αυτό επιτρέπει στο UI να δείξει «η τιμή έρχεται
   * από το `.env`, δεν την έχεις ορίσει εδώ».
   */
  readonly resolvedFrom: Readonly<Record<SettingKey, SettingSource>>;
};

/**
 * Snapshot με **όλες** τις υποχρεωτικές ρυθμίσεις παρούσες.
 *
 * Την εγγύηση δεν τη δίνει ο χρήστης του τύπου αλλά το gate του T29: τα
 * μονοπάτια που χτυπούν Zoho/OpenRouter δέχονται μόνο αυτόν τον τύπο, οπότε
 * ημιτελής ρύθμιση δεν μπορεί να φτάσει εκεί χωρίς σφάλμα μεταγλώττισης.
 */
export type ConfiguredSettingsSnapshot = SettingsSnapshot &
  Readonly<Required<Pick<Settings, RequiredSettingKey>>>;

/**
 * Type guard: το snapshot έχει κάθε υποχρεωτική ρύθμιση.
 *
 * Ο έλεγχος είναι `undefined`, όχι truthiness — αλλά και κενό string μετράει
 * ως απούσα τιμή, γιατί ένα κενό folder ID στο Zoho είναι χειρότερο από
 * απουσία: γίνεται κλήση που αποτυγχάνει (ή, χειρότερα, πετυχαίνει αλλού).
 */
export function isConfigured(
  snapshot: SettingsSnapshot,
): snapshot is ConfiguredSettingsSnapshot {
  return missingRequiredKeys(snapshot).length === 0;
}

/** Οι υποχρεωτικές ρυθμίσεις που λείπουν από ένα snapshot. */
export function missingRequiredKeys(snapshot: SettingsSnapshot): SettingKey[] {
  return REQUIRED_SETTINGS.filter((key) => {
    const value = (snapshot as Record<string, unknown>)[key];
    return typeof value !== 'string' || value.trim() === '';
  });
}

/**
 * Απόπειρα χρήσης υποχρεωτικής ρύθμισης που δεν έχει οριστεί (D18).
 *
 * Μέχρι το D17 αυτό ήταν αδύνατο: το boot απαιτούσε τις τιμές και κρασάριζε
 * χωρίς αυτές. Τώρα η εφαρμογή σηκώνεται αρύθμιστη, οπότε το σφάλμα
 * μετακινείται στο σημείο χρήσης — ρητά και με όνομα, αντί για κενό
 * `destfolderId` που το Zoho θα δεχόταν σιωπηλά.
 */
export class MissingSettingError extends Error {
  constructor(readonly setting: SettingKey) {
    super(
      `Η υποχρεωτική ρύθμιση "${setting}" (${SETTINGS_DEFINITION[setting].env}) ` +
        'δεν έχει οριστεί — όρισέ την από το API ρυθμίσεων ή στο .env.',
    );
    this.name = 'MissingSettingError';
  }
}

/**
 * Η τιμή μιας υποχρεωτικής ρύθμισης, ή `MissingSettingError`.
 *
 * Ούτε `!` ούτε κενό string: και τα δύο μεταθέτουν την αποτυχία σε ένα
 * σημείο μακριά από την αιτία της — μια κλήση προς το Zoho με κενό id.
 */
export function requireSetting<K extends RequiredSettingKey>(
  // Δέχεται και υποσύνολα του snapshot (`Pick<...>`): τα stages και οι
  // clients δηλώνουν μόνο τις ρυθμίσεις που όντως διαβάζουν.
  snapshot: Partial<Record<K, string | undefined>>,
  key: K,
): string {
  const value = (snapshot as Record<string, unknown>)[key];

  if (typeof value !== 'string' || value.trim() === '') {
    throw new MissingSettingError(key);
  }

  return value;
}
