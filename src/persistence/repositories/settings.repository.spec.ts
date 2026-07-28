import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import {
  AppSettings,
  AppSettingsDocument,
} from '../schemas/app-settings.schema';
import {
  SettingsHistory,
  SettingsHistoryDocument,
} from '../schemas/settings-history.schema';
import {
  ORPHAN_HISTORY_ENTRY_MAX_AGE_MS,
  SettingsRepository,
} from './settings.repository';
import { SettingsVersionConflictError } from '../../common/errors/domain-errors';

describe('SettingsRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: SettingsRepository;
  let settingsModel: Model<AppSettingsDocument>;
  let historyModel: Model<SettingsHistoryDocument>;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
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
  }, 60_000);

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

  // Ανάκαμψη από ημιτελή προηγούμενη απόπειρα: το history entry γράφτηκε
  // (unique index στο version), αλλά το app_settings δεν πρόλαβε να
  // ενημερωθεί (network error, restart, ό,τι δήποτε εκτός duplicate key).
  // Χωρίς ανάκαμψη, κάθε επόμενο save με το ίδιο expectedVersion θα
  // χτυπούσε ξανά και ξανά E11000 στο ίδιο ορφανό entry.
  describe('ανάκαμψη από ορφανό history entry', () => {
    it('αντικαθιστά ορφανό entry (app_settings δεν έφτασε ποτέ εκεί, changedAt παλαιότερο του κατωφλιού) και ολοκληρώνει κανονικά το save', async () => {
      const first = await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      // Προσομοίωση: μια προηγούμενη απόπειρα έγραψε το history entry για
      // το επόμενο version, αλλά απέτυχε πριν προλάβει να ενημερώσει το
      // app_settings — το app_settings έμεινε στο `first.version`. Το
      // changedAt είναι ρητά παλαιότερο του κατωφλιού, ώστε να μην μπορεί να
      // περάσει για in-flight writer.
      await historyModel.create({
        version: first.version + 1,
        changes: [
          { key: 'shadowMode', from: true, to: 'ποτέ δεν εφαρμόστηκε' },
        ],
        changedAt: new Date(
          Date.now() - ORPHAN_HISTORY_ENTRY_MAX_AGE_MS - 5_000,
        ),
        changedBy: 'ghost-attempt',
      });

      const second = await repository.save({
        values: { shadowMode: false },
        expectedVersion: first.version, // το app_settings είναι ακόμη εδώ
        changedBy: 'admin@example.com',
      });

      expect(second.version).toBe(first.version + 1);
      expect(second.values).toEqual({ shadowMode: false });

      const stored = await settingsModel.findById('singleton').lean();
      expect(stored?.version).toBe(first.version + 1);

      // Το ορφανό entry αντικαταστάθηκε, δεν προστέθηκε τρίτο entry.
      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(2);
      expect(entries[1]?.version).toBe(first.version + 1);
      expect(entries[1]?.changedBy).toBe('admin@example.com');
      expect(entries[1]?.changes).toEqual([
        { key: 'shadowMode', from: true, to: false },
      ]);
    });

    it('entry με φρέσκο changedAt δεν αντικαθίσταται — πιθανός in-flight writer, SettingsVersionConflictError', async () => {
      const first = await repository.save({
        values: { shadowMode: true },
        expectedVersion: 0,
        changedBy: 'admin@example.com',
      });

      // Προσομοίωση race: ένας άλλος writer μόλις έγραψε το history entry
      // (changedAt φρέσκο, μέσα στο κατώφλι) αλλά δεν έχει προλάβει ακόμη να
      // ενημερώσει το app_settings — που παραμένει στο `first.version`.
      await historyModel.create({
        version: first.version + 1,
        changes: [{ key: 'shadowMode', from: true, to: false }],
        changedAt: new Date(),
        changedBy: 'in-flight-writer',
      });

      await expect(
        repository.save({
          values: { shadowMode: false },
          expectedVersion: first.version,
          changedBy: 'admin@example.com',
        }),
      ).rejects.toThrow(SettingsVersionConflictError);

      // Το entry του (πιθανού) ενεργού writer παραμένει ανέπαφο — καμία
      // σιωπηλή αντικατάσταση.
      const entries = await historyModel.find().sort({ version: 1 }).lean();
      expect(entries).toHaveLength(2);
      expect(entries[1]?.changedBy).toBe('in-flight-writer');
      expect(entries[1]?.changes).toEqual([
        { key: 'shadowMode', from: true, to: false },
      ]);

      // Το app_settings δεν καταπατήθηκε — παραμένει στο παλιό version.
      const stored = await settingsModel.findById('singleton').lean();
      expect(stored?.version).toBe(first.version);
    });

    it('δεν καταπίνει πραγματικό conflict: entry που αντιστοιχεί σε ήδη εφαρμοσμένη έκδοση → SettingsVersionConflictError', async () => {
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
      const findByIdSpy = jest
        .spyOn(settingsModel, 'findById')
        .mockReturnValueOnce({
          lean: () => ({ exec: () => Promise.resolve(staleSnapshot) }),
        } as unknown as ReturnType<typeof settingsModel.findById>);

      // Ένας άλλος writer προλαβαίνει να ολοκληρώσει πλήρως: history entry
      // ΚΑΙ ενημέρωση του app_settings στο νέο version.
      await historyModel.create({
        version: first.version + 1,
        changes: [{ key: 'shadowMode', from: true, to: false }],
        changedAt: new Date(),
        changedBy: 'other-writer',
      });
      await settingsModel.updateOne(
        { _id: 'singleton' },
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
        // πραγματική εγγραφή του history χτυπά duplicate key στο ήδη
        // υπαρκτό entry του other-writer.
        await repository.save({
          values: { shadowMode: false },
          expectedVersion: first.version,
          changedBy: 'admin@example.com',
        });
      } catch (error) {
        caught = error;
      }

      findByIdSpy.mockRestore();

      expect(caught).toBeInstanceOf(SettingsVersionConflictError);
      // Ποτέ raw MongoServerError (π.χ. E11000) προς τον καλούντα.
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
