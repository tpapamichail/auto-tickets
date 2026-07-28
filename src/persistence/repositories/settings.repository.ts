import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';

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
 * Η Mongo επισημαίνει με αυτό το label σφάλματα transaction που δικαιολογούν
 * retry ολόκληρης της απόπειρας (π.χ. `WriteConflict` όταν δύο transactions
 * αγγίζουν το ίδιο έγγραφο). Το `session.withTransaction()` κάνει ήδη αυτό
 * το retry εσωτερικά· αν παρ' όλα αυτά το σφάλμα φτάσει ως εδώ (π.χ. λήξη
 * του retry budget), το αντιμετωπίζουμε ως optimistic-lock conflict.
 */
function isTransientTransactionError(error: unknown): boolean {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('errorLabels' in error)
  ) {
    return false;
  }
  const labels = (error as { errorLabels?: unknown }).errorLabels;
  return Array.isArray(labels) && labels.includes('TransientTransactionError');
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
 * ── Ατομικότητα με transaction (T32) ────────────────────────────────
 * Το `docker-compose.yml` σηκώνει Mongo ως replica set ενός μέλους (`rs0`),
 * άρα οι multi-document transactions είναι διαθέσιμες. Το `save()` τυλίγει
 * τα δύο γραψίματα (`settings_history` και `app_settings`) σε μία
 * transaction: ή περνάνε και τα δύο ή δεν περνάει κανένα — καμία πλέον
 * ανάγκη για σειρά εγγραφών, ανίχνευση ορφανών entries ή κατώφλι ηλικίας.
 *
 * Χρειάζεται replica set: μια standalone Mongo (π.χ. `MongoMemoryServer`
 * χωρίς replSet) δεν υποστηρίζει `startSession().withTransaction()` και το
 * `save()` θα πετάξει σφάλμα στην πρώτη κλήση. Το test setup χρησιμοποιεί
 * `MongoMemoryReplSet` για τον ίδιο λόγο.
 *
 * Το optimistic locking **παραμένει** — η transaction δίνει ατομικότητα,
 * όχι απομόνωση από ταυτόχρονους writers. Το φίλτρο `{ _id: 'singleton',
 * version: expectedVersion }` στο `findOneAndUpdate` είναι αυτό που εμποδίζει
 * δύο ταυτόχρονα PUT να χαθεί το ένα σιωπηλά· η transaction το συμπληρώνει,
 * δεν το αντικαθιστά. Ένα conflict μέσα σε transaction μπορεί να έρθει είτε
 * ως duplicate key (unique index στο `settings_history.version`) είτε ως
 * `WriteConflict`/`TransientTransactionError` από τη Mongo — και τα δύο
 * μεταφράζονται σε `SettingsVersionConflictError`, ποτέ ακατέργαστο σφάλμα
 * Mongo προς τον καλούντα (acceptance από το T27, εξακολουθεί να ισχύει).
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
    @InjectConnection()
    private readonly connection: Connection,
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

    const session = await this.connection.startSession();
    try {
      const updated = await session.withTransaction(async () => {
        // Πρώτο γράψιμο: το history entry. Το unique index στο `version`
        // εγγυάται ότι δύο ταυτόχρονες transactions με το ίδιο νέο version
        // δεν μπορούν και οι δύο να κάνουν commit.
        await this.historyModel.create(
          [
            {
              version: newVersion,
              changes,
              changedAt: now,
              changedBy: input.changedBy,
            },
          ],
          { session },
        );

        // Δεύτερο γράψιμο: το ίδιο optimistic-lock φίλτρο όπως πριν —
        // η transaction δίνει ατομικότητα, όχι απομόνωση από άλλους writers.
        return this.settingsModel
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
            { upsert: true, returnDocument: 'after', session },
          )
          .lean()
          .exec();
      });

      if (!updated) {
        throw new SettingsVersionConflictError(input.expectedVersion, null);
      }

      return {
        values: updated.values,
        version: updated.version,
        updatedAt: updated.updatedAt,
        updatedBy: updated.updatedBy,
      };
    } catch (error) {
      if (error instanceof SettingsVersionConflictError) {
        throw error;
      }
      if (isDuplicateKeyError(error) || isTransientTransactionError(error)) {
        // Κάποιος άλλος πρόλαβε να γράψει πάνω στο ίδιο version/έγγραφο ενόσω
        // η transaction ήταν σε εξέλιξη. Η transaction κάνει abort από μόνη
        // της — τίποτα δεν έμεινε γραμμένο, ούτε ορφανό entry.
        throw new SettingsVersionConflictError(input.expectedVersion, null);
      }
      throw error;
    } finally {
      await session.endSession();
    }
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
