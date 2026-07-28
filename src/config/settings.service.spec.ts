import { Logger } from '@nestjs/common';

import { SettingsVersionConflictError } from '../common/errors/domain-errors';
import type {
  SettingsRepository,
  StoredSettings,
} from '../persistence/repositories/settings.repository';
import { ENV_TO_SETTING, REQUIRED_SETTINGS } from './settings.schema';
import { SETTINGS_CACHE_TTL_MS, SettingsService } from './settings.service';
import { isConfigured } from './settings.types';

/**
 * Οι τιμές που καθιστούν ένα snapshot πλήρες (`isConfigured`). Γράφονται μία
 * φορά εδώ ώστε τα tests να μη χρειάζεται να απαριθμούν τα οκτώ υποχρεωτικά
 * κλειδιά — και ώστε μια αλλαγή στο `REQUIRED_SETTINGS` να φανεί ως αποτυχία,
 * όχι ως σιωπηλά ημιτελές fixture.
 */
function allRequiredValues(): Record<string, unknown> {
  return Object.fromEntries(REQUIRED_SETTINGS.map((key) => [key, `${key}-1`]));
}

type RepositoryStub = {
  load: jest.Mock<Promise<StoredSettings | null>, []>;
  save: jest.Mock;
  history: jest.Mock;
};

function storedSettings(
  values: Record<string, unknown>,
  version = 1,
): StoredSettings {
  return {
    values,
    version,
    updatedAt: new Date('2026-07-28T10:00:00.000Z'),
    updatedBy: 'tests',
  };
}

describe('SettingsService', () => {
  let repository: RepositoryStub;
  let service: SettingsService;
  let warn: jest.SpyInstance;
  let now: number;
  let savedEnv: Record<string, string | undefined>;

  function build(): SettingsService {
    return new SettingsService(repository as unknown as SettingsRepository);
  }

  beforeEach(() => {
    // Το `process.env` είναι κοινό ανά jest worker: χωρίς καθάρισμα, ένα άλλο
    // spec που φόρτωσε `.env` θα άλλαζε σιωπηλά το αποτέλεσμα εδώ.
    savedEnv = {};
    for (const name of Object.keys(ENV_TO_SETTING)) {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    }

    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    repository = {
      load: jest
        .fn<Promise<StoredSettings | null>, []>()
        .mockResolvedValue(null),
      save: jest.fn(),
      history: jest.fn(),
    };
    service = build();
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    jest.restoreAllMocks();
  });

  describe('η αλυσίδα Mongo → env → default', () => {
    it('παίρνει την τιμή από τη βάση και τη σημειώνει ως db', async () => {
      repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));

      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(7);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('db');
    });

    it('πέφτει στο env όταν η βάση δεν έχει την τιμή', async () => {
      process.env.POLL_PAGE_SIZE = '11';

      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(11);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('env');
    });

    it('πέφτει στο default όταν δεν υπάρχει ούτε στη βάση ούτε στο env', async () => {
      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(50);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('default');
    });

    it('η βάση κερδίζει όταν η τιμή υπάρχει και στα δύο', async () => {
      process.env.POLL_PAGE_SIZE = '11';
      repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));

      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(7);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('db');
    });

    it('κρατά το false της βάσης αντί να πέσει στο env', async () => {
      process.env.SHADOW_MODE = 'true';
      repository.load.mockResolvedValue(storedSettings({ shadowMode: false }));

      const snapshot = await service.snapshot();

      expect(snapshot.shadowMode).toBe(false);
      expect(snapshot.resolvedFrom.shadowMode).toBe('db');
    });

    it('κρατά το 0 της βάσης αντί να πέσει στο env', async () => {
      process.env.POLL_OVERLAP_MINUTES = '10';
      repository.load.mockResolvedValue(
        storedSettings({ pollOverlapMinutes: 0 }),
      );

      const snapshot = await service.snapshot();

      expect(snapshot.pollOverlapMinutes).toBe(0);
      expect(snapshot.resolvedFrom.pollOverlapMinutes).toBe('db');
    });

    it('κρατά την κενή λίστα της βάσης αντί να πέσει στο env', async () => {
      process.env.BLOCKED_DOMAINS = 'spam.example';
      repository.load.mockResolvedValue(storedSettings({ blockedDomains: [] }));

      const snapshot = await service.snapshot();

      expect(snapshot.blockedDomains).toEqual([]);
      expect(snapshot.resolvedFrom.blockedDomains).toBe('db');
    });

    it('διαβάζει comma-separated λίστες από το env όπως πριν', async () => {
      process.env.BLOCKED_DOMAINS = 'Spam.example, Bulk.example ';

      const snapshot = await service.snapshot();

      expect(snapshot.blockedDomains).toEqual(['spam.example', 'bulk.example']);
    });

    it('διαβάζει "false" από το env ως boolean, όχι ως κείμενο', async () => {
      process.env.SHADOW_MODE = 'false';

      const snapshot = await service.snapshot();

      expect(snapshot.shadowMode).toBe(false);
    });

    it('πέφτει στο default με warn όταν η τιμή του env είναι άκυρη, χωρίς exception', async () => {
      process.env.POLL_PAGE_SIZE = 'όχι-αριθμός';

      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(50);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('default');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('POLL_PAGE_SIZE'),
      );
    });

    it('επιστρέφει το version της βάσης, ή 0 όταν δεν έχει γραφτεί τίποτα', async () => {
      expect((await service.snapshot()).version).toBe(0);

      repository.load.mockResolvedValue(storedSettings({}, 4));
      now += SETTINGS_CACHE_TTL_MS + 1;

      expect((await service.snapshot()).version).toBe(4);
    });

    it('επιστρέφει immutable snapshot', async () => {
      const snapshot = await service.snapshot();

      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.blockedDomains)).toBe(true);
    });
  });

  describe('missingRequired', () => {
    it('επιστρέφει ακριβώς τις υποχρεωτικές ρυθμίσεις που λείπουν', async () => {
      const values = allRequiredValues();
      delete values.zohoDeskOrgId;
      delete values.openRouterModel;
      repository.load.mockResolvedValue(storedSettings(values));

      expect(await service.missingRequired()).toEqual([
        'zohoDeskOrgId',
        'openRouterModel',
      ]);
    });

    it('επιστρέφει κενή λίστα όταν όλες οι υποχρεωτικές είναι ρυθμισμένες', async () => {
      repository.load.mockResolvedValue(storedSettings(allRequiredValues()));

      expect(await service.missingRequired()).toEqual([]);
      expect(isConfigured(await service.snapshot())).toBe(true);
    });

    it('μετρά και τις τιμές που έρχονται από το env', async () => {
      process.env.ZOHO_DESK_ORG_ID = '919565358';
      const values = allRequiredValues();
      delete values.zohoDeskOrgId;
      delete values.openRouterModel;
      repository.load.mockResolvedValue(storedSettings(values));

      expect(await service.missingRequired()).toEqual(['openRouterModel']);
    });
  });

  describe('cache με TTL 30 δευτερολέπτων', () => {
    it('δεν ξαναχτυπά τη Mongo μέσα στο TTL', async () => {
      await service.snapshot();
      now += SETTINGS_CACHE_TTL_MS - 1;
      await service.snapshot();

      expect(repository.load).toHaveBeenCalledTimes(1);
    });

    it('ξαναδιαβάζει μετά τη λήξη του TTL', async () => {
      await service.snapshot();
      now += SETTINGS_CACHE_TTL_MS + 1;
      await service.snapshot();

      expect(repository.load).toHaveBeenCalledTimes(2);
    });

    it('δύο ταυτόχρονες κλήσεις μετά τη λήξη κάνουν μία ανάγνωση', async () => {
      let release: (value: StoredSettings | null) => void = () => {};
      repository.load.mockImplementation(
        () =>
          new Promise<StoredSettings | null>((resolve) => {
            release = resolve;
          }),
      );

      const first = service.snapshot();
      const second = service.snapshot();
      release(storedSettings({ pollPageSize: 9 }));

      expect((await first).pollPageSize).toBe(9);
      expect((await second).pollPageSize).toBe(9);
      expect(repository.load).toHaveBeenCalledTimes(1);
    });

    it('το update ακυρώνει το cache αμέσως', async () => {
      repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));
      repository.save.mockResolvedValue(
        storedSettings({ pollPageSize: 12 }, 2),
      );

      await service.snapshot();
      await service.update(
        { pollPageSize: 12 },
        { expectedVersion: 1, changedBy: 'tests' },
      );

      repository.load.mockResolvedValue(
        storedSettings({ pollPageSize: 12 }, 2),
      );
      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(12);
      expect(repository.load).toHaveBeenCalledTimes(2);
    });
  });

  describe('ανθεκτικότητα όταν η Mongo δεν απαντά', () => {
    it('επιστρέφει το τελευταίο γνωστό snapshot με warn', async () => {
      repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));
      await service.snapshot();

      repository.load.mockRejectedValue(new Error('Mongo unreachable'));
      now += SETTINGS_CACHE_TTL_MS + 1;
      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(7);
      expect(warn).toHaveBeenCalled();
    });

    it('χωρίς προηγούμενο snapshot πέφτει σε env και defaults, χωρίς exception', async () => {
      process.env.POLL_PAGE_SIZE = '11';
      repository.load.mockRejectedValue(new Error('Mongo unreachable'));

      const snapshot = await service.snapshot();

      expect(snapshot.pollPageSize).toBe(11);
      expect(snapshot.maxContentChars).toBe(6000);
      expect(snapshot.version).toBe(0);
    });
  });

  describe('update', () => {
    it('γράφει partial μέσω του repository και επιστρέφει το νέο snapshot', async () => {
      repository.save.mockResolvedValue(
        storedSettings({ pollPageSize: 12 }, 3),
      );

      const snapshot = await service.update(
        { pollPageSize: 12 },
        { expectedVersion: 2, changedBy: 'admin' },
      );

      expect(repository.save).toHaveBeenCalledWith({
        values: { pollPageSize: 12 },
        expectedVersion: 2,
        changedBy: 'admin',
      });
      expect(snapshot.pollPageSize).toBe(12);
      expect(snapshot.version).toBe(3);
      expect(snapshot.resolvedFrom.pollPageSize).toBe('db');
    });

    it('προωθεί το SettingsVersionConflictError χωρίς να αγγίξει το cache', async () => {
      repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));
      await service.snapshot();

      repository.save.mockRejectedValue(new SettingsVersionConflictError(1, 2));

      await expect(
        service.update(
          { pollPageSize: 12 },
          { expectedVersion: 1, changedBy: 'admin' },
        ),
      ).rejects.toBeInstanceOf(SettingsVersionConflictError);

      expect((await service.snapshot()).pollPageSize).toBe(7);
      expect(repository.load).toHaveBeenCalledTimes(1);
    });
  });

  describe('version', () => {
    it('επιστρέφει το version της τρέχουσας κατάστασης', async () => {
      repository.load.mockResolvedValue(storedSettings({}, 5));

      expect(await service.version()).toBe(5);
    });
  });

  describe('isConfigured', () => {
    it('είναι false όσο λείπει έστω μία υποχρεωτική ρύθμιση', async () => {
      const values = allRequiredValues();
      delete values.zohoMailAccountId;
      repository.load.mockResolvedValue(storedSettings(values));

      expect(isConfigured(await service.snapshot())).toBe(false);
    });
  });
});
