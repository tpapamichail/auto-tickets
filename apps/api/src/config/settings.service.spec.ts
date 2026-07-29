import { Logger } from '@nestjs/common';

import { SettingsVersionConflictError } from '../common/errors/domain-errors';
import type {
  SettingsRepository,
  StoredSettings,
} from '../persistence/repositories/settings.repository';
import { validateEnv } from './env.schema';
import { ENV_TO_SETTING, REQUIRED_SETTINGS } from './settings.schema';
import { SETTINGS_CACHE_TTL_MS, SettingsService } from './settings.service';
import { isConfigured } from './settings.types';

/**
 * Το ελάχιστο env που χρειάζεται το `validateEnv` για να περάσει τα
 * bootstrap — σαν να ήρθε από αρχείο `.env`, όχι από πραγματική μεταβλητή
 * περιβάλλοντος (T34). Οι λειτουργικές τιμές μπαίνουν ξεχωριστά σε κάθε test.
 */
function bootstrapEnv(): Record<string, string> {
  return {
    MONGO_URI: 'mongodb://localhost:27017/zoho-triage-test',
    ZOHO_CLIENT_ID: 'client-id',
    ZOHO_CLIENT_SECRET: 'client-secret',
    ZOHO_MAIL_REFRESH_TOKEN: 'mail-refresh-token',
    ZOHO_DESK_REFRESH_TOKEN: 'desk-refresh-token',
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    OPENROUTER_API_KEY: 'sk-or-key',
    ADMIN_BEARER_TOKEN: 'a'.repeat(24),
  };
}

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

    /**
     * T37: η λίστα τμημάτων φτάνει από το env ως JSON. Άκυρο JSON δεν ρίχνει
     * την εφαρμογή — η ρύθμιση αγνοείται με warn και ισχύει η κενή λίστα,
     * δηλαδή «όπως πριν»: κάθε ticket στο προεπιλεγμένο τμήμα.
     */
    it('διαβάζει τη λίστα τμημάτων από το env, και αγνοεί με warn το άκυρο JSON', async () => {
      process.env.ZOHO_DESK_DEPARTMENTS = JSON.stringify([
        {
          key: 'sales',
          label: 'Πωλήσεις',
          description: 'Τιμές και νέες παραγγελίες.',
          zohoDepartmentId: 'DEP-1',
        },
      ]);

      const fromEnv = await service.snapshot();

      expect(fromEnv.zohoDeskDepartments).toEqual([
        {
          key: 'sales',
          label: 'Πωλήσεις',
          description: 'Τιμές και νέες παραγγελίες.',
          zohoDepartmentId: 'DEP-1',
        },
      ]);
      expect(fromEnv.resolvedFrom.zohoDeskDepartments).toBe('env');

      process.env.ZOHO_DESK_DEPARTMENTS = '{όχι JSON';
      const broken = await build().snapshot();

      expect(broken.zohoDeskDepartments).toEqual([]);
      expect(broken.resolvedFrom.zohoDeskDepartments).toBe('default');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('ZOHO_DESK_DEPARTMENTS'),
      );
    });

    /**
     * T34: η κάλυψη του crash που είχε το `validateEnv` για `SHADOW_MODE=yes`
     * μετακινείται εδώ (D18) — το `env.schema.spec.ts` πλέον ελέγχει μόνο ότι
     * η τιμή περνά αυτούσια. Η σωστή, τελική συμπεριφορά — warn + default,
     * χωρίς exception — ελέγχεται εδώ, στον καταναλωτή.
     */
    it('πέφτει στο default με warn όταν το SHADOW_MODE έχει άκυρη τιμή, χωρίς exception', async () => {
      process.env.SHADOW_MODE = 'yes';

      const snapshot = await service.snapshot();

      expect(snapshot.shadowMode).toBe(true);
      expect(snapshot.resolvedFrom.shadowMode).toBe('default');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('SHADOW_MODE'));
    });

    /**
     * Το test ολοκλήρωσης του T34 — η απόδειξη ότι η αλυσίδα Mongo → env →
     * default του D17 λειτουργεί από άκρη σε άκρη, **και με τιμές που ήρθαν
     * από αρχείο `.env`**, όχι μόνο με πραγματικές μεταβλητές περιβάλλοντος.
     *
     * Αναπαράγει ό,τι κάνει το `@nestjs/config` στο boot: περνά το raw env
     * (σαν να ήρθε από αρχείο) από το `validateEnv`, και μετά αναθέτει το
     * αποτέλεσμα στο `process.env` — ακριβώς όπως το `assignVariablesToProcess`.
     * Καμία εγγραφή στη Mongo. Πριν τη διόρθωση του T34 αυτό απέτυχε: το
     * `validateEnv` επέστρεφε μόνο τις bootstrap μεταβλητές, οπότε
     * `ZOHO_MAIL_ACCOUNT_ID`/`POLL_PAGE_SIZE` δεν έφταναν ποτέ στο
     * `process.env` και ο `SettingsService` έπεφτε σιωπηλά στο default.
     */
    it('τιμή που ήρθε μόνο από αρχείο .env φτάνει στον SettingsService μέσω process.env, με resolvedFrom "env"', async () => {
      const fileEnv = {
        ...bootstrapEnv(),
        ZOHO_MAIL_ACCOUNT_ID: 'account-from-dotenv-file',
        POLL_PAGE_SIZE: '77',
      };

      const validated = validateEnv(fileEnv);
      const touchedKeys = Object.keys(validated);
      const previousValues: Record<string, string | undefined> = {};
      for (const key of touchedKeys) {
        previousValues[key] = process.env[key];
      }

      try {
        // Ό,τι κάνει το @nestjs/config μετά το validate: assignVariablesToProcess.
        Object.assign(process.env, validated);

        const snapshot = await service.snapshot();

        expect(snapshot.zohoMailAccountId).toBe('account-from-dotenv-file');
        expect(snapshot.resolvedFrom.zohoMailAccountId).toBe('env');
        expect(snapshot.pollPageSize).toBe(77);
        expect(snapshot.resolvedFrom.pollPageSize).toBe('env');
      } finally {
        for (const key of touchedKeys) {
          const previous = previousValues[key];
          if (previous === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = previous;
          }
        }
      }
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

      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          values: { pollPageSize: 12 },
          expectedVersion: 2,
          changedBy: 'admin',
        }),
      );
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

    /**
     * T35, μέρος Α: το `SettingsService.update()` περνά την **επιλυμένη**
     * κατάσταση πριν το γράψιμο (db → env → default) στο repository, ως
     * `resolvedPrevious` — μόνο ο service ξέρει τι λέει το `.env`, το
     * repository δεν πρέπει να μάθει (δες `settings.repository.ts`).
     */
    describe('resolvedPrevious περνά την επιλυμένη κατάσταση πριν το γράψιμο', () => {
      function resolvedPreviousArg(): {
        values: Record<string, unknown>;
        resolvedFrom: Record<string, string>;
      } {
        const call = repository.save.mock.calls[0] as [
          {
            resolvedPrevious: {
              values: Record<string, unknown>;
              resolvedFrom: Record<string, string>;
            };
          },
        ];
        return call[0].resolvedPrevious;
      }

      it('τιμή που ήδη υπάρχει στη βάση → resolvedPrevious με fromSource db', async () => {
        repository.load.mockResolvedValue(storedSettings({ pollPageSize: 7 }));
        repository.save.mockResolvedValue(
          storedSettings({ pollPageSize: 12 }, 2),
        );

        await service.update(
          { pollPageSize: 12 },
          { expectedVersion: 1, changedBy: 'admin' },
        );

        const resolvedPrevious = resolvedPreviousArg();
        expect(resolvedPrevious.values.pollPageSize).toBe(7);
        expect(resolvedPrevious.resolvedFrom.pollPageSize).toBe('db');
      });

      it('τιμή που ήρθε μόνο από το env → resolvedPrevious με fromSource env', async () => {
        process.env.POLL_PAGE_SIZE = '11';
        repository.save.mockResolvedValue(
          storedSettings({ pollPageSize: 25 }, 1),
        );

        await service.update(
          { pollPageSize: 25 },
          { expectedVersion: 0, changedBy: 'admin' },
        );

        const resolvedPrevious = resolvedPreviousArg();
        expect(resolvedPrevious.values.pollPageSize).toBe(11);
        expect(resolvedPrevious.resolvedFrom.pollPageSize).toBe('env');
      });

      it('καμία τιμή πουθενά → resolvedPrevious με fromSource default', async () => {
        repository.save.mockResolvedValue(
          storedSettings({ pollPageSize: 25 }, 1),
        );

        await service.update(
          { pollPageSize: 25 },
          { expectedVersion: 0, changedBy: 'admin' },
        );

        const resolvedPrevious = resolvedPreviousArg();
        expect(resolvedPrevious.values.pollPageSize).toBe(50);
        expect(resolvedPrevious.resolvedFrom.pollPageSize).toBe('default');
      });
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
