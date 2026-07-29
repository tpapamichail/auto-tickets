import { Injectable, Logger } from '@nestjs/common';

import { SettingsRepository } from '../persistence/repositories/settings.repository';
import type { StoredSettings } from '../persistence/repositories/settings.repository';
import {
  SETTINGS_DEFAULTS,
  SETTING_KEYS,
  readSettingsFromEnv,
} from './settings.schema';
import type { Settings } from './settings.schema';
import { missingRequiredKeys } from './settings.types';
import type { SettingSource, SettingsSnapshot } from './settings.types';

/**
 * Πόσο ζει ένα cached snapshot. Το D17 το ορίζει ρητά στα 30'': ο poller
 * τρέχει κάθε 90'', οπότε η καθυστέρηση διάδοσης μιας αλλαγής είναι μικρότερη
 * από έναν κύκλο — και το κόστος ενός pub/sub subscriber με τα tests του δεν
 * δικαιολογείται από το κέρδος.
 */
export const SETTINGS_CACHE_TTL_MS = 30_000;

interface CachedSnapshot {
  snapshot: SettingsSnapshot;
  expiresAt: number;
}

/**
 * Οι λειτουργικές ρυθμίσεις, με την αλυσίδα **Mongo → env → default** (D17).
 *
 * ── Γιατί το env δεν είναι μεταβατικό ────────────────────────────────
 * Το `.env` παραμένει έγκυρη πηγή για κάθε ρύθμιση που δεν έχει ακόμη γραφτεί
 * στη βάση: επιτρέπει σε ένα περιβάλλον να σηκωθεί πλήρως ρυθμισμένο χωρίς
 * κανένα γράψιμο, κάνει τη μετάβαση μη-καταστροφική και κρατά τα e2e tests
 * ικανά να ορίσουν ρυθμίσεις χωρίς Mongo.
 *
 * ── Τι εγγυάται ─────────────────────────────────────────────────────
 * - Το `snapshot()` επιστρέφει **πάντα** πλήρες, immutable αντικείμενο —
 *   ποτέ partial, ποτέ exception επειδή λείπει ρύθμιση. Οι υποχρεωτικές που
 *   λείπουν φαίνονται ως `undefined` και απαριθμούνται από το
 *   `missingRequired()` (D18).
 * - Άκυρη τιμή στο env **δεν κρασάρει**: `warn` και πτώση στο default. Το
 *   boot δεν σκάει πια για ρύθμιση που διορθώνεται από το UI.
 * - Αν η Mongo δεν απαντά, επιστρέφεται το **τελευταίο γνωστό** snapshot. Μια
 *   στιγμιαία διακοπή της βάσης δεν σταματά επεξεργασία email που ήδη τρέχει.
 *
 * ── Ταυτόχρονες κλήσεις ─────────────────────────────────────────────
 * Μετά τη λήξη του TTL, ένα burst από jobs θα χτυπούσε τη Mongo ταυτόχρονα.
 * Το in-flight promise (ίδιο μοτίβο με το mutex του `ZohoAuthService`) τα
 * συγκεντρώνει σε **μία** ανάγνωση.
 */
@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  private cached: CachedSnapshot | null = null;

  /** Η ανάγνωση που τρέχει τώρα — ένα mutex, όχι per-key. */
  private inFlight: Promise<SettingsSnapshot> | null = null;

  /**
   * Τα προβλήματα του env που έχουν ήδη καταγραφεί. Χωρίς αυτό, μια άκυρη
   * μεταβλητή θα παρήγαγε γραμμή `warn` κάθε 30'' για πάντα και το log θα
   * έπαυε να διαβάζεται.
   */
  private readonly reportedEnvIssues = new Set<string>();

  constructor(private readonly repository: SettingsRepository) {}

  /** Πλήρες, immutable, με κάθε ρύθμιση επιλυμένη. Ποτέ partial. */
  snapshot(): Promise<SettingsSnapshot> {
    const cached = this.cached;
    if (cached !== null && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.snapshot);
    }

    // Ο έλεγχος και η ανάθεση γίνονται **σύγχρονα**, χωρίς ενδιάμεσο `await`:
    // αλλιώς θα ξέφευγαν παράλληλες αναγνώσεις ανάμεσα στα δύο.
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const inFlight = this.reload().finally(() => {
      // Καθαρισμός και στην αποτυχία: αλλιώς κάθε επόμενη κλήση θα κολλούσε
      // για πάντα στο ίδιο rejected promise.
      if (this.inFlight === inFlight) {
        this.inFlight = null;
      }
    });

    this.inFlight = inFlight;
    return inFlight;
  }

  /** Οι required ρυθμίσεις που λείπουν. Κενή λίστα → configured (D18). */
  async missingRequired(): Promise<string[]> {
    return missingRequiredKeys(await this.snapshot());
  }

  /**
   * Γράφει **partial** — ό,τι δεν σταλεί δεν αγγίζεται. Πετά
   * `SettingsVersionConflictError` όταν το `expectedVersion` δεν ταιριάζει.
   *
   * Το cache ακυρώνεται **αμέσως**: ο χρήστης που πάτησε αποθήκευση πρέπει να
   * δει το αποτέλεσμα, όχι να περιμένει τη λήξη του TTL. Σε conflict δεν
   * αγγίζεται τίποτα — καμία εγγραφή δεν έγινε.
   *
   * Το τρέχον, **επιλυμένο** snapshot (db → env → default) περνά στο
   * repository ως `resolvedPrevious` (T35) — μόνο για το `from`/`fromSource`
   * του history entry, όχι για το ίδιο το γράψιμο. Διαβάζεται **πριν** το
   * `save()`, ώστε να είναι η κατάσταση που ίσχυε πριν από αυτή ακριβώς την
   * αλλαγή.
   */
  async update(
    values: Partial<Settings>,
    opts: { expectedVersion: number; changedBy: string },
  ): Promise<SettingsSnapshot> {
    const previous = await this.snapshot();

    const stored = await this.repository.save({
      values,
      expectedVersion: opts.expectedVersion,
      changedBy: opts.changedBy,
      resolvedPrevious: {
        values: previous,
        resolvedFrom: previous.resolvedFrom,
      },
    });

    this.cached = null;
    this.inFlight = null;

    return this.resolve(stored);
  }

  /** Το version της τρέχουσας κατάστασης — το χρειάζεται το UI για το PUT. */
  async version(): Promise<number> {
    return (await this.snapshot()).version;
  }

  private async reload(): Promise<SettingsSnapshot> {
    let stored: StoredSettings | null;

    try {
      stored = await this.repository.load();
    } catch (error) {
      const previous = this.cached;
      if (previous !== null) {
        // Το cache **δεν** ανανεώνεται: η επόμενη κλήση ξαναδοκιμάζει τη
        // Mongo αντί να παγώσει την παλιά τιμή για άλλα 30''.
        this.logger.warn(
          `Η ανάγνωση των ρυθμίσεων από τη Mongo απέτυχε (${describe(error)}) — ` +
            `επιστρέφεται το τελευταίο γνωστό snapshot (version ${previous.snapshot.version}).`,
        );
        return previous.snapshot;
      }

      this.logger.warn(
        `Η ανάγνωση των ρυθμίσεων από τη Mongo απέτυχε (${describe(error)}) και ` +
          'δεν υπάρχει προηγούμενο snapshot — ισχύουν οι τιμές του env και τα defaults.',
      );
      stored = null;
    }

    const snapshot = this.resolve(stored);
    this.cached = { snapshot, expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS };
    return snapshot;
  }

  /**
   * Ανά ρύθμιση: βάση → env → default.
   *
   * Ο έλεγχος της βάσης γίνεται με `hasOwn`, **ποτέ** με truthiness: `false`,
   * `0` και `[]` είναι έγκυρες τιμές, και ένας έλεγχος αληθοφάνειας θα τις
   * έριχνε σιωπηλά στο env fallback — δηλαδή θα αγνοούσε ακριβώς τις
   * ρυθμίσεις που ο χρήστης μόλις απενεργοποίησε.
   */
  private resolve(stored: StoredSettings | null): SettingsSnapshot {
    const fromEnv = this.readEnv();
    const values: Record<string, unknown> = {};
    const resolvedFrom: Record<string, SettingSource> = {};

    for (const key of SETTING_KEYS) {
      if (stored !== null && Object.hasOwn(stored.values, key)) {
        values[key] = freezeValue(stored.values[key]);
        resolvedFrom[key] = 'db';
        continue;
      }

      if (Object.hasOwn(fromEnv, key)) {
        values[key] = freezeValue(fromEnv[key]);
        resolvedFrom[key] = 'env';
        continue;
      }

      const fallback = SETTINGS_DEFAULTS[key];
      if (fallback !== undefined) {
        values[key] = freezeValue(fallback);
      }
      resolvedFrom[key] = 'default';
    }

    return Object.freeze({
      ...values,
      version: stored?.version ?? 0,
      resolvedFrom: Object.freeze(resolvedFrom),
    }) as SettingsSnapshot;
  }

  /**
   * Το env περνά από το **ίδιο** zod με το API (`readSettingsFromEnv` του
   * T26): το comma-separated → `string[]` και το `'true'`/`'false'` → boolean
   * δουλεύουν όπως πριν, αλλιώς μια εγκατάσταση που σήμερα δουλεύει με `.env`
   * θα άλλαζε συμπεριφορά σιωπηλά.
   *
   * Είναι μία από τις δύο θέσεις του codebase που διαβάζουν `process.env` — η
   * άλλη είναι το `validateEnv`. Και οι δύο ζουν στο `config/`.
   */
  private readEnv(): Partial<Settings> {
    const { values, issues } = readSettingsFromEnv(process.env);

    for (const issue of issues) {
      const signature = `${issue.env}:${issue.message}`;
      if (this.reportedEnvIssues.has(signature)) {
        continue;
      }
      this.reportedEnvIssues.add(signature);
      this.logger.warn(
        `Η μεταβλητή ${issue.env} ${issue.message} — αγνοείται και ισχύει η ` +
          'προεπιλεγμένη τιμή. Η ρύθμιση διορθώνεται από το API ρυθμίσεων.',
      );
    }

    return values;
  }
}

/** Οι λίστες παγώνουν κι αυτές: immutable snapshot σημαίνει σε κάθε βάθος. */
function freezeValue(value: unknown): unknown {
  return Array.isArray(value)
    ? Object.freeze([...(value as unknown[])])
    : value;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά connection string. */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
