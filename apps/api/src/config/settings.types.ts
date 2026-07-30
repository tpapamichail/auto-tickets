import type { Disposition, SettingSource } from '@auto-tickets/shared';

import {
  DISPOSITIONS,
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
 * `@auto-tickets/shared` (T41), γιατί ταξιδεύει στο `resolvedFrom` του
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

// ── Οι εκβάσεις και οι προορισμοί τους (D24) ───────────────────

/** Οι τρεις εκβάσεις που μπορεί να έχει ένα μήνυμα (D16/D24). */
export const DISPOSITION_OUTCOMES = ['review', 'ticketed', 'skipped'] as const;

export type DispositionOutcome = (typeof DISPOSITION_OUTCOMES)[number];

export type { Disposition };

interface DispositionTargets {
  /** Η ρύθμιση που λέει τι γίνεται με αυτή την έκβαση. */
  readonly disposition: SettingKey;
  /** Ο φάκελος-προορισμός — χρειάζεται σε `move` και `both`. */
  readonly folder: SettingKey;
  /** Η ετικέτα — χρειάζεται σε `label` και `both`. */
  readonly label: SettingKey;
  /** Πώς λέγεται η έκβαση όταν μιλάμε σε άνθρωπο. */
  readonly title: string;
}

/**
 * Ποια ρύθμιση αφορά ποια έκβαση. Ένας πίνακας, ώστε readiness, PUT και (στο
 * T51) το act stage να μη χρειάζεται να ξαναγράψουν τις ίδιες αντιστοιχίσεις.
 */
export const DISPOSITION_TARGETS = {
  review: {
    disposition: 'zohoMailReviewDisposition',
    folder: 'zohoMailReviewFolderId',
    label: 'zohoMailReviewLabelId',
    title: 'όσα χρειάζονται ανθρώπινο έλεγχο',
  },
  ticketed: {
    disposition: 'zohoMailTicketedDisposition',
    folder: 'zohoMailTicketedFolderId',
    label: 'zohoMailTicketedLabelId',
    title: 'όσα έγιναν ticket',
  },
  skipped: {
    disposition: 'zohoMailSkippedDisposition',
    folder: 'zohoMailSkippedFolderId',
    label: 'zohoMailSkippedLabelId',
    title: 'όσα παραλείφθηκαν',
  },
} as const satisfies Record<DispositionOutcome, DispositionTargets>;

/** Πώς λέγεται η κάθε έκβαση στα ελληνικά, μέσα σε μήνυμα σφάλματος. */
const DISPOSITION_TITLES: Readonly<Record<Disposition, string>> = {
  move: 'μετακίνηση σε φάκελο',
  label: 'ετικέτα',
  both: 'φάκελος και ετικέτα',
};

/**
 * Τι ζητά η έκβαση, όπως τη ρύθμισε ο χρήστης.
 *
 * **Fail-safe στο `move`**: τιμή που δεν αναγνωρίζεται (παλιό snapshot, χειρο-
 * κίνητη εγγραφή στη βάση) σημαίνει τη συμπεριφορά του D16, όχι «καμία
 * ενέργεια» — ένα μήνυμα χωρίς σήμανση είναι μήνυμα που χάθηκε.
 */
export function dispositionOf(
  values: Partial<SettingsValues>,
  outcome: DispositionOutcome,
): Disposition {
  const value = read(values, DISPOSITION_TARGETS[outcome].disposition);
  return (DISPOSITIONS as readonly string[]).includes(value as string)
    ? (value as Disposition)
    : 'move';
}

/** `move`/`both` χρησιμοποιούν φάκελο· `label` όχι. */
export function dispositionUsesFolder(disposition: Disposition): boolean {
  return disposition !== 'label';
}

/** `label`/`both` χρησιμοποιούν ετικέτα· `move` όχι. */
export function dispositionUsesLabel(disposition: Disposition): boolean {
  return disposition !== 'move';
}

/** Μία ρύθμιση που λείπει για να εκτελεστεί η έκβαση όπως ζητήθηκε. */
export interface MissingDispositionTarget {
  readonly outcome: DispositionOutcome;
  readonly key: SettingKey;
}

/**
 * Τα κλειδιά που λείπουν για να εκτελεστεί η έκβαση όπως ζητήθηκε (D24).
 *
 * Μία συνάρτηση, μία πηγή αλήθειας: την καλεί και το readiness gate και το
 * validation του PUT. Κενό ή whitespace string μετρά ως **απόν** — ίδια
 * σύμβαση με το `folderId()` του act stage, όπου κενό id δεν στέλνεται ποτέ
 * στο Zoho.
 */
export function missingDispositionTargets(
  values: Partial<SettingsValues>,
): readonly MissingDispositionTarget[] {
  const missing: MissingDispositionTarget[] = [];

  for (const outcome of DISPOSITION_OUTCOMES) {
    const targets = DISPOSITION_TARGETS[outcome];
    const disposition = dispositionOf(values, outcome);

    if (
      dispositionUsesFolder(disposition) &&
      !isPresent(read(values, targets.folder))
    ) {
      missing.push({ outcome, key: targets.folder });
    }
    if (
      dispositionUsesLabel(disposition) &&
      !isPresent(read(values, targets.label))
    ) {
      missing.push({ outcome, key: targets.label });
    }
  }

  return missing;
}

/**
 * Το μήνυμα που βλέπει ο άνθρωπος. Λέει **ποια έκβαση** και **τι** της λείπει:
 * ένα σκέτο «λείπει φάκελος» πάνω σε τρεις εκβάσεις δεν βοηθά κανέναν.
 */
export function describeMissingDispositionTarget(
  values: Partial<SettingsValues>,
  target: MissingDispositionTarget,
): string {
  const targets = DISPOSITION_TARGETS[target.outcome];
  const disposition = dispositionOf(values, target.outcome);
  const needs = target.key === targets.folder ? 'φάκελο' : 'ετικέτα';

  return (
    `Η έκβαση "${targets.title}" είναι ρυθμισμένη σε ` +
    `"${disposition}" (${DISPOSITION_TITLES[disposition]}) και χρειάζεται ` +
    `${needs}, αλλά η ρύθμιση "${target.key}" ` +
    `(${SETTINGS_DEFINITION[target.key].env}) δεν έχει οριστεί.`
  );
}

/** Κενό ή μόνο κενά μετρά ως απόν — ποτέ κενό id προς το Zoho. */
function isPresent(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

function read(values: Partial<SettingsValues>, key: SettingKey): unknown {
  return (values as Record<string, unknown>)[key];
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
