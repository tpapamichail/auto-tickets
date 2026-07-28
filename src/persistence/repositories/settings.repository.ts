import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  AppSettings,
  APP_SETTINGS_SINGLETON_ID,
} from '../schemas/app-settings.schema';
import {
  SettingsChange,
  SettingsHistory,
  SettingsHistoryDocument,
} from '../schemas/settings-history.schema';
import { SettingsVersionConflictError } from '../../common/errors/domain-errors';

const MONGO_DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * Κατώφλι ηλικίας που ξεχωρίζει ένα **πραγματικά ορφανό** `settings_history`
 * entry (κατάλοιπο αποτυχημένης απόπειρας, `app_settings` δεν θα φτάσει ποτέ
 * εκεί) από έναν **in-flight** writer (βρίσκεται ακόμη ανάμεσα στα δύο
 * γραψίματα, το `app_settings` φτάνει σε ελάχιστα ms). Χωρίς transaction ή
 * ρητό πεδίο κατάστασης, η ηλικία είναι το φθηνό σήμα που τα ξεχωρίζει.
 *
 * Τα 60'' είναι σκόπιμα άνετα και προς τις δύο κατευθύνσεις: τάξη μεγέθους
 * **πάνω** από κάθε ρεαλιστική διάρκεια ενός `save` (δύο διαδοχικές Mongo
 * εγγραφές — χιλιοστά έως λίγες εκατοντάδες ms υπό κανονικό φόρτο, ώστε ένας
 * γνήσιος in-flight writer να μην κριθεί ποτέ λανθασμένα ορφανός), αλλά
 * τάξεις μεγέθους **κάτω** από «κάποιος θα το προσέξει» (ένα instance
 * κολλημένο 60'' ανάμεσα σε δύο γραψίματα έχει ήδη πυροδοτήσει health
 * checks/alerts αλλού στο σύστημα, άρα δεν μένει ρύθμιση κλειδωμένη σιωπηλά
 * επ' αόριστον).
 */
export const ORPHAN_HISTORY_ENTRY_MAX_AGE_MS = 60_000;

export interface StoredSettings {
  values: Record<string, unknown>;
  version: number;
  updatedAt: Date;
  updatedBy: string;
}

export interface SaveSettingsInput {
  /** Partial — merge πάνω στις υπάρχουσες τιμές, ποτέ replace (D17). */
  values: Record<string, unknown>;
  expectedVersion: number;
  changedBy: string;
}

export interface SettingsHistoryEntry {
  version: number;
  changes: SettingsChange[];
  changedAt: Date;
  changedBy: string;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === MONGO_DUPLICATE_KEY_ERROR_CODE
  );
}

/**
 * Deep equality για τιμές ρυθμίσεων (string, number, boolean, string[]).
 *
 * Οι ρυθμίσεις περιλαμβάνουν `string[]` (`blockedDomains`, `dropSenders`).
 * Το `!==` σε πίνακες θα κατέγραφε αλλαγή σε κάθε αποθήκευση — ακόμη κι όταν
 * το περιεχόμενο είναι ταυτόσημο, απλώς νέα αναφορά πίνακα — και θα έσπαγε
 * σιωπηλά τον κανόνα «PUT χωρίς αλλαγή δεν αυξάνει version».
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      return false;
    }
    return (
      a.length === b.length &&
      a.every((value, index) => deepEqual(value, b[index]))
    );
  }

  const aIsObject = typeof a === 'object' && a !== null;
  const bIsObject = typeof b === 'object' && b !== null;
  if (aIsObject && bIsObject) {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    return aKeys.every((key) => deepEqual(aRecord[key], bRecord[key]));
  }

  return false;
}

/**
 * Ποιά πεδία **όντως** άλλαξαν ανάμεσα στις τρέχουσες τιμές και σε αυτές που
 * έφτασαν στο `save`. Μόνο τα κλειδιά που στάλθηκαν εξετάζονται — αυτά που
 * λείπουν από το partial input δεν αγγίζονται, άρα δεν μπορούν να «άλλαξαν».
 */
function diffChanges(
  currentValues: Record<string, unknown>,
  incomingValues: Record<string, unknown>,
): SettingsChange[] {
  const changes: SettingsChange[] = [];
  for (const key of Object.keys(incomingValues)) {
    const from = currentValues[key];
    const to = incomingValues[key];
    if (!deepEqual(from, to)) {
      changes.push({ key, from, to });
    }
  }
  return changes;
}

/**
 * Αποθήκευση των λειτουργικών ρυθμίσεων με optimistic locking και πλήρες
 * ιστορικό αλλαγών (D17, T27).
 *
 * ── Ατομικότητα χωρίς transactions ──────────────────────────────────
 * Το `docker-compose.yml` σηκώνει `mongo:8` **χωρίς** replica set, άρα οι
 * multi-document transactions της Mongo δεν είναι διαθέσιμες — ούτε σε
 * production ούτε στο `mongodb-memory-server` (default standalone instance)
 * που τρέχουν τα integration tests. Η λύση είναι η σειρά εγγραφής:
 *
 * 1. Πρώτα το `settings_history`, με το **νέο** version. Το unique index
 *    στο `version` εγγυάται ότι δύο ταυτόχρονες απόπειρες με το ίδιο νέο
 *    version δεν μπορούν και οι δύο να πετύχουν.
 * 2. Μετά το `app_settings`, με `findOneAndUpdate` φιλτραρισμένο στο
 *    **παλιό** (`expectedVersion`) — το optimistic lock.
 *
 * Αν το βήμα 2 αποτύχει (conflict ή σφάλμα δικτύου ανάμεσα στα δύο
 * γραψίματα), μένει ένα ορφανό `settings_history` entry: μια εγγραφή
 * ιστορικού που δεν αντιστοιχεί ποτέ σε τρέχον `version` του `app_settings`.
 * Η αντίστροφη σειρά (πρώτα `app_settings`, μετά `settings_history`) θα
 * άφηνε το χειρότερο σενάριο: μια αλλαγή ρύθμισης **χωρίς καμία εξήγηση**
 * στο ιστορικό — ακριβώς αυτό που το D17 υπάρχει για να αποτρέψει.
 *
 * Το ορφανό entry δεν είναι απλώς ανιχνεύσιμο και αβλαβές — είναι
 * **αυτο-ιώμενο στην επόμενη απόπειρα**: το unique index στο `version` κάνει
 * την επόμενη κλήση του `save` με το ίδιο `expectedVersion` να ξαναχτυπήσει
 * πάνω στο ίδιο entry (`writeHistoryEntry`). Εκεί ξεχωρίζουμε, με **φρέσκο**
 * διάβασμα του `app_settings.version` τη στιγμή του duplicate key error (όχι
 * το `currentVersion` που διαβάστηκε στην αρχή του `save` — εκείνο ισούται
 * εξ ορισμού με `newVersion - 1`, οπότε η σύγκριση θα ήταν πάντα αληθής και
 * δεν θα ξεχώριζε τίποτα):
 *
 * Δύο συνθήκες πρέπει να ισχύουν **μαζί** για να θεωρηθεί το entry ορφανό:
 *
 * - Το φρέσκο `app_settings.version` είναι **μικρότερο** από το version του
 *   entry που συγκρούστηκε → το `app_settings` δεν έφτασε ποτέ εκεί.
 * - Το `changedAt` του entry είναι **παλαιότερο** από
 *   `ORPHAN_HISTORY_ENTRY_MAX_AGE_MS` (60'', δες σταθερά) → όχι απλώς «δεν
 *   έφτασε ακόμη», αλλά «δεν πρόκειται να φτάσει».
 *
 * Η δεύτερη συνθήκη είναι αυτή που κλείνει το race των ταυτόχρονων writers:
 * χωρίς αυτήν, ένας **in-flight** writer (έγραψε μόλις το `settings_history`
 * και βρίσκεται ακόμη στον δρόμο προς το `app_settings`) θα φαινόταν
 * πανομοιότυπος με ένα γνήσιο ορφανό — και ο δεύτερος writer θα αντικαθιστούσε
 * σιωπηλά το entry του πρώτου, αφήνοντας το `app_settings` να περιγράφει τον
 * έναν writer και το `settings_history` τον άλλον. Με το κατώφλι ηλικίας, ο
 * δεύτερος writer παίρνει αντ' αυτού καθαρό `SettingsVersionConflictError`:
 * ξαναφορτώνει, βλέπει το νέο version, ξαναπροσπαθεί. Η ανάκαμψη από γνήσιο
 * ορφανό συνεχίζει να δουλεύει κανονικά — απλώς μετά το κατώφλι.
 *
 * Αν και οι δύο συνθήκες ισχύουν → το entry αντικαθίσταται με τα τρέχοντα
 * δεδομένα και το `save` συνεχίζει κανονικά. Αλλιώς → πραγματικό conflict:
 * `SettingsVersionConflictError`, όχι σιωπηλή αντικατάσταση μιας έγκυρης (ή
 * ενδεχομένως έγκυρης) εγγραφής.
 */
@Injectable()
export class SettingsRepository {
  constructor(
    /**
     * `Model<AppSettings>` (χωρίς `& Document`) εδώ επίτηδες, όπως στο
     * `ClassificationAuditRepository`: το σχήμα ορίζει ρητά `_id: string`
     * (singleton literal), που συγκρούεται με τον τύπο `_id` του
     * `Document` mixin — με `AppSettingsDocument` το `findOneAndUpdate` δεν
     * βρίσκει overload που να δέχεται `{ _id: ..., version: ... }` ως filter.
     */
    @InjectModel(AppSettings.name)
    private readonly settingsModel: Model<AppSettings>,
    @InjectModel(SettingsHistory.name)
    private readonly historyModel: Model<SettingsHistoryDocument>,
  ) {}

  async load(): Promise<StoredSettings | null> {
    const doc = await this.settingsModel
      .findById(APP_SETTINGS_SINGLETON_ID)
      .lean()
      .exec();
    if (!doc) {
      return null;
    }
    return {
      values: doc.values,
      version: doc.version,
      updatedAt: doc.updatedAt,
      updatedBy: doc.updatedBy,
    };
  }

  async save(input: SaveSettingsInput): Promise<StoredSettings> {
    const current = await this.settingsModel
      .findById(APP_SETTINGS_SINGLETON_ID)
      .lean()
      .exec();
    const currentValues = current?.values ?? {};
    const currentVersion = current?.version ?? 0;

    // Ειδική περίπτωση: expectedVersion 0 σε κενή βάση επιτρέπει το πρώτο
    // upsert. Οποιοδήποτε άλλο expectedVersion σε κενή βάση είναι conflict.
    if (currentVersion !== input.expectedVersion) {
      throw new SettingsVersionConflictError(
        input.expectedVersion,
        current ? currentVersion : null,
      );
    }

    const changes = diffChanges(currentValues, input.values);

    // Ένα PUT που δεν αλλάζει τίποτα δεν είναι γεγονός: κανένα history
    // entry, το version μένει ίδιο.
    if (changes.length === 0) {
      return {
        values: currentValues,
        version: currentVersion,
        updatedAt: current?.updatedAt ?? new Date(),
        updatedBy: current?.updatedBy ?? input.changedBy,
      };
    }

    const mergedValues = { ...currentValues, ...input.values };
    const newVersion = currentVersion + 1;
    const now = new Date();

    await this.writeHistoryEntry(newVersion, changes, now, input.changedBy);

    let updated: AppSettings | null;
    try {
      updated = await this.settingsModel
        .findOneAndUpdate(
          { _id: APP_SETTINGS_SINGLETON_ID, version: input.expectedVersion },
          {
            $set: {
              values: mergedValues,
              version: newVersion,
              updatedAt: now,
              updatedBy: input.changedBy,
            },
          },
          { upsert: true, returnDocument: 'after' },
        )
        .lean()
        .exec();
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        // Κάποιος άλλος πρόλαβε να γράψει ανάμεσα στο διάβασμα παραπάνω και
        // αυτό το σημείο — το ορφανό history entry είναι το τίμημα (δες
        // block comment της κλάσης).
        throw new SettingsVersionConflictError(input.expectedVersion, null);
      }
      throw error;
    }

    if (!updated) {
      throw new SettingsVersionConflictError(input.expectedVersion, null);
    }

    return {
      values: updated.values,
      version: updated.version,
      updatedAt: updated.updatedAt,
      updatedBy: updated.updatedBy,
    };
  }

  /**
   * Γράφει το `settings_history` entry για το `newVersion`. Ανακτήσιμη σε
   * duplicate key: όταν το `version` υπάρχει ήδη, ξεχωρίζει ορφανό entry
   * (κατάλοιπο αποτυχημένης προηγούμενης απόπειρας — ασφαλές να
   * αντικατασταθεί) από πραγματικό conflict (κάποιος άλλος ολοκλήρωσε ήδη ή
   * βρίσκεται ακόμη εν εξελίξει σε αυτή την έκδοση — πρέπει να πετάξει). Δες
   * το block comment της κλάσης για την πλήρη ανάλυση, συμπεριλαμβανομένου
   * του ρόλου του `ORPHAN_HISTORY_ENTRY_MAX_AGE_MS`.
   */
  private async writeHistoryEntry(
    newVersion: number,
    changes: SettingsChange[],
    now: Date,
    changedBy: string,
  ): Promise<void> {
    try {
      await this.historyModel.create({
        version: newVersion,
        changes,
        changedAt: now,
        changedBy,
      });
      return;
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
    }

    // Duplicate key στο version: φρέσκο διάβασμα και του app_settings και
    // του ίδιου του entry που συγκρούστηκε — ΟΧΙ το currentVersion που
    // διαβάστηκε στην αρχή του save, γιατί εκείνο ισούται εξ ορισμού με
    // newVersion - 1 και η σύγκριση θα ήταν πάντα αληθής (δες block comment
    // της κλάσης).
    const [latest, existing] = await Promise.all([
      this.settingsModel.findById(APP_SETTINGS_SINGLETON_ID).lean().exec(),
      this.historyModel.findOne({ version: newVersion }).lean().exec(),
    ]);
    const latestVersion = latest?.version ?? 0;

    const appSettingsNeverGotThere = newVersion > latestVersion;
    const isStale =
      existing !== null &&
      now.getTime() - existing.changedAt.getTime() >
        ORPHAN_HISTORY_ENTRY_MAX_AGE_MS;

    if (appSettingsNeverGotThere && isStale) {
      // Ορφανό: το app_settings δεν έφτασε ποτέ σε αυτό το version ΚΑΙ το
      // entry είναι πολύ παλιό για να είναι ενεργός writer. Αντικαθιστούμε
      // το περιεχόμενό του με τα δικά μας δεδομένα — αυτο-ίαση, όχι νέα
      // εγγραφή (το version παραμένει μοναδικό).
      await this.historyModel.updateOne(
        { version: newVersion },
        { $set: { changes, changedAt: now, changedBy } },
      );
      return;
    }

    // Πραγματικό conflict: είτε το app_settings έχει ήδη φτάσει (ή
    // προσπεράσει) αυτό το version, είτε το entry είναι φρέσκο — πιθανός
    // in-flight writer που δεν έχει προλάβει ακόμη να γράψει το
    // app_settings. Και στις δύο περιπτώσεις δεν αντικαθιστούμε.
    throw new SettingsVersionConflictError(
      newVersion - 1,
      latest ? latestVersion : null,
    );
  }

  async history(limit: number): Promise<SettingsHistoryEntry[]> {
    const docs = await this.historyModel
      .find()
      .sort({ changedAt: -1 })
      .limit(limit)
      .lean()
      .exec();

    return docs.map((doc) => ({
      version: doc.version,
      changes: doc.changes,
      changedAt: doc.changedAt,
      changedBy: doc.changedBy,
    }));
  }
}
