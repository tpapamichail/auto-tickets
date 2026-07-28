import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model, QueryFilter } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import {
  AppSettings,
  AppSettingsDocument,
} from '../schemas/app-settings.schema';
import {
  SettingsHistory,
  SettingsHistoryDocument,
} from '../schemas/settings-history.schema';
import { SettingsRepository } from './settings.repository';
import { SettingsVersionConflictError } from '../../common/errors/domain-errors';

// MongoMemoryReplSet (όχι MongoMemoryServer) — το save() γράφει με
// transaction, και οι multi-document transactions της Mongo δεν δουλεύουν σε
// standalone instance. Το στήσιμο ενός replica set ενός μέλους είναι αισθητά
// πιο αργό (χρειάζεται replSetInitiate + εκλογή PRIMARY), γι' αυτό μόνο αυτό
// το spec το πληρώνει — τα υπόλοιπα repositories δεν χρειάζονται transactions.
describe('SettingsRepository (integration, mongodb-memory-replset)', () => {
  let mongod: MongoMemoryReplSet;
  let connection: Connection;
  let repository: SettingsRepository;
  let settingsModel: Model<AppSettingsDocument>;
  let historyModel: Model<SettingsHistoryDocument>;

  beforeAll(async () => {
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(SettingsRepository);
    settingsModel = moduleRef.get<Model<AppSettingsDocument>>(
      getModelToken(AppSettings.name),
    );
    historyModel = moduleRef.get<Model<SettingsHistoryDocument>>(
      getModelToken(SettingsHistory.name),
    );

    await connection.syncIndexes();
  }, 120_000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  afterEach(async () => {
    await settingsModel.deleteMany({});
    await historyModel.deleteMany({});
  });

  describe('load', () => {
    it('επιστρέφει null όταν δεν υπάρχει κανένα έγγραφο ρυθμίσεων', async () => {
      await expect(repository.load()).resolves.toBeNull();
    });

    it('επιστρέφει τις αποθηκευμένες ρυθμίσεις όταν υπάρχει έγγραφο', async () => {
      await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      const loaded = await repository.load();
      expect(loaded?.values).toEqual({ shadowMode: true });
      expect(loaded?.version).toBe(1);
      expect(loaded?.updatedBy).toBe('admin@example.com');
      expect(loaded?.updatedAt).toBeInstanceOf(Date);
    });
  });

  describe('save', () => {
    it('πρώτο save σε κενή βάση με expectedVersion 0 δημιουργεί το έγγραφο με version 1', async () => {
      const result = await repository.save({
        values: { shadowMode: false, maxContentChars: 6000 },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      expect(result.version).toBe(1);
      expect(result.values).toEqual({
        shadowMode: false,
        maxContentChars: 6000,
      });

      const stored = await settingsModel.findById('singleton').lean();
      expect(stored?.version).toBe(1);
    });

    it('πετά SettingsVersionConflictError όταν το expectedVersion δεν είναι 0 σε κενή βάση', async () => {
      await expect(
        repository.save({
          values: { shadowMode: true },
          expectedVersion: 3,
          changedBy: 'admin@example.com',
        }),
      ).rejects.toThrow(SettingsVersionConflictError);
    });

    it('πετά SettingsVersionConflictError όταν το expectedVersion είναι ξεπερασμένο', async () => {
      await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      await expect(
        repository.save({
          values: { shadowMode: false },
          expectedVersion: 0, // ξεπερασμένο — το τρέχον version είναι ήδη 1
          changedBy: 'other@example.com',
        }),
      ).rejects.toThrow(SettingsVersionConflictError);
    });

    it('κάνει merge τις τιμές — ρύθμιση που δεν στάλθηκε επιβιώνει', async () => {
      const first = await repository.save({
        values: { shadowMode: true, maxContentChars: 6000 },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      const second = await repository.save({
        values: { shadowMode: false },
        expectedVersion: first.version,
        changedBy: 'admin@example.com',
      });

      expect(second.values).toEqual({
        shadowMode: false,
        maxContentChars: 6000,
      });
      expect(second.version).toBe(2);
    });

    it('save χωρίς καμία πραγματική αλλαγή δεν αυξάνει το version και δεν γράφει history', async () => {
      const first = await repository.save({
        values: { shadowMode: true, blockedDomains: ['spam.com'] },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      const second = await repository.save({
        values: { shadowMode: true, blockedDomains: ['spam.com'] },
        expectedVersion: first.version,
        changedBy: 'admin@example.com',
      });

      expect(second.version).toBe(first.version);

      const historyCount = await historyModel.countDocuments();
      expect(historyCount).toBe(1); // μόνο η πρώτη αλλαγή
    });

    it('θεωρεί ισοδύναμα δύο πίνακες με το ίδιο περιεχόμενο αλλά διαφορετική αναφορά (deep equality)', async () => {
      const first = await repository.save({
        values: { blockedDomains: ['a.com', 'b.com'] },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      // Νέα αναφορά πίνακα, ίδιο περιεχόμενο, ίδια σειρά.
      const second = await repository.save({
        values: { blockedDomains: ['a.com', 'b.com'] },
        expectedVersion: first.version,
        changedBy: 'admin@example.com',
      });

      expect(second.version).toBe(first.version);
      const historyCount = await historyModel.countDocuments();
      expect(historyCount).toBe(1);
    });

    it('καταγράφει αλλαγή όταν το περιεχόμενο του πίνακα πράγματι διαφέρει', async () => {
      const first = await repository.save({
        values: { blockedDomains: ['a.com'] },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      await repository.save({
        values: { blockedDomains: ['a.com', 'b.com'] },
        expectedVersion: first.version,
        changedBy: 'admin@example.com',
      });

      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(2);
      expect(entries[1]?.changes).toEqual([
        { key: 'blockedDomains', from: ['a.com'], to: ['a.com', 'b.com'] },
      ]);
    });
  });

  describe('settings_history', () => {
    it('γράφει μόνο τα πεδία που όντως άλλαξαν, με σωστά from/to', async () => {
      const first = await repository.save({
        values: { shadowMode: true, maxContentChars: 6000 },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      await repository.save({
        values: { shadowMode: false, maxContentChars: 6000 }, // maxContentChars ίδιο
        expectedVersion: first.version,
        changedBy: 'admin@example.com',
      });

      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(2);

      expect(entries[0]?.version).toBe(1);
      expect(entries[0]?.changes).toEqual(
        expect.arrayContaining([
          { key: 'shadowMode', from: undefined, to: true },
          { key: 'maxContentChars', from: undefined, to: 6000 },
        ]),
      );

      expect(entries[1]?.version).toBe(2);
      expect(entries[1]?.changes).toEqual([
        { key: 'shadowMode', from: true, to: false },
      ]);
      expect(entries[1]?.changedBy).toBe('admin@example.com');
      expect(entries[1]?.changedAt).toBeInstanceOf(Date);
    });

    it('δημιουργεί unique index στο version', async () => {
      const indexes = await connection.collection('settings_history').indexes();

      const versionIndex = indexes.find(
        (idx) => idx.key && idx.key.version === 1,
      );
      expect(versionIndex).toBeDefined();
      expect(versionIndex?.unique).toBe(true);
    });

    it('δημιουργεί φθίνον index στο changedAt', async () => {
      const indexes = await connection.collection('settings_history').indexes();

      const changedAtIndex = indexes.find(
        (idx) => idx.key && idx.key.changedAt === -1,
      );
      expect(changedAtIndex).toBeDefined();
    });
  });

  describe('history', () => {
    it('επιστρέφει τις εγγραφές πιο πρόσφατες πρώτα, μέχρι το limit', async () => {
      let version = 0;
      for (const value of [1, 2, 3]) {
        const result = await repository.save({
          values: { maxContentChars: value },
          expectedVersion: version,
          changedBy: 'admin@example.com',
        });
        version = result.version;
      }

      const entries = await repository.history(2);
      expect(entries).toHaveLength(2);
      expect(entries[0]?.version).toBe(3);
      expect(entries[1]?.version).toBe(2);
    });
  });

  // Ατομικότητα μέσω transaction (T32): με replica set διαθέσιμο, το save()
  // τυλίγει και τα δύο γραψίματα σε μία transaction — καμία πλέον ανάγκη για
  // ανίχνευση ορφανών entries ή κατώφλι ηλικίας.
  describe('ατομικότητα του save (transaction)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('γράφει και τα δύο έγγραφα ή κανένα — στημένη αποτυχία στο δεύτερο γράψιμο δεν αφήνει ορφανό history entry', async () => {
      const first = await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      // Το settings_history entry (πρώτο γράψιμο) θα προλάβει να εκτελεστεί
      // μέσα στην transaction· το findOneAndUpdate (δεύτερο γράψιμο) πετάει.
      // Χωρίς transaction, το πρώτο γράψιμο θα είχε ήδη γίνει commit και θα
      // έμενε ορφανό. Με transaction, ολόκληρη η απόπειρα πρέπει να γυρίσει
      // πίσω.
      const failure = new Error(
        'στημένη αποτυχία στο δεύτερο γράψιμο (findOneAndUpdate)',
      );
      const findOneAndUpdateSpy = jest
        .spyOn(settingsModel, 'findOneAndUpdate')
        .mockReturnValueOnce({
          lean: () => ({ exec: () => Promise.reject(failure) }),
        } as unknown as ReturnType<typeof settingsModel.findOneAndUpdate>);

      await expect(
        repository.save({
          values: { shadowMode: false },
          expectedVersion: first.version,
          changedBy: 'admin@example.com',
        }),
      ).rejects.toThrow(failure);

      findOneAndUpdateSpy.mockRestore();

      // Ούτε το app_settings άλλαξε...
      const stored = await settingsModel.findById('singleton').lean();
      expect(stored?.version).toBe(first.version);
      expect(stored?.values).toEqual({ shadowMode: true });

      // ...ούτε έμεινε εγγραφή στο settings_history για την αποτυχημένη
      // απόπειρα — μόνο η πρώτη, επιτυχημένη εγγραφή παραμένει.
      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(1);
      expect(entries[0]?.version).toBe(first.version);
    });

    it('conflict μέσα στην transaction εξακολουθεί να είναι SettingsVersionConflictError, ποτέ ακατέργαστο σφάλμα Mongo', async () => {
      const first = await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      // Το «stale» snapshot που θα δει ο precheck του save (προσομοιώνει
      // race: ο writer διάβασε πριν προλάβει να ολοκληρώσει ένας άλλος).
      const staleSnapshot = {
        _id: 'singleton',
        values: first.values,
        version: first.version,
        updatedAt: first.updatedAt,
        updatedBy: first.updatedBy,
      };
      jest.spyOn(settingsModel, 'findById').mockReturnValueOnce({
        lean: () => ({ exec: () => Promise.resolve(staleSnapshot) }),
      } as unknown as ReturnType<typeof settingsModel.findById>);

      // Ένας άλλος writer προλαβαίνει να ολοκληρώσει πλήρως πριν την
      // transaction του precheck-victim: history entry ΚΑΙ ενημέρωση του
      // app_settings στο νέο version.
      await historyModel.create({
        version: first.version + 1,
        changes: [{ key: 'shadowMode', from: true, to: false }],
        changedAt: new Date(),
        changedBy: 'other-writer',
      });
      await settingsModel.updateOne(
        // Το mongoose intersect-άρει το `_id: string` του schema (δες
        // app-settings.schema.ts) με το built-in `_id` του `Document`, οπότε
        // ένα literal string filter δεν περνά το typecheck παρότι το schema
        // δηλώνει ρητά `_id: String`. Στενό cast μόνο για το φίλτρο.
        { _id: 'singleton' } as QueryFilter<AppSettingsDocument>,
        {
          $set: {
            values: { shadowMode: false },
            version: first.version + 1,
            updatedAt: new Date(),
            updatedBy: 'other-writer',
          },
        },
      );

      let caught: unknown;
      try {
        // Ο precheck βλέπει το stale version (μέσω του mock) και περνά· η
        // transaction χτυπά πάνω στο ήδη υπαρκτό entry/version.
        await repository.save({
          values: { shadowMode: false },
          expectedVersion: first.version,
          changedBy: 'admin@example.com',
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(SettingsVersionConflictError);
      // Ποτέ raw MongoServerError (π.χ. E11000/WriteConflict) προς τον καλούντα.
      expect((caught as Error).name).toBe('SettingsVersionConflictError');
      expect((caught as Error).name).not.toBe('MongoServerError');

      // Κανένα επιπλέον entry, το ιστορικό του other-writer παραμένει ανέπαφο.
      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(2);
      expect(entries[1]?.changedBy).toBe('other-writer');

      const stored = await settingsModel.findById('singleton').lean();
      expect(stored?.updatedBy).toBe('other-writer');
    });
  });
});
