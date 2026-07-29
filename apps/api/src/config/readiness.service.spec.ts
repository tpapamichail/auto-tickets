import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import type { ModelVerification } from '../classification/llm/openrouter.client';
import { MetricsService } from '../metrics/metrics.service';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import type {
  FolderVerification,
  MailFolderSettings,
} from '../zoho/mail/zoho-mail.client';
import { READINESS_CACHE_TTL_MS, ReadinessService } from './readiness.service';
import { SettingsService } from './settings.service';
import type { SettingsSnapshot } from './settings.types';

/** Πλήρες snapshot: κάθε υποχρεωτική ρύθμιση στη θέση της, flags ανοιχτά. */
function configuredSnapshot(
  overrides: Record<string, unknown> = {},
): SettingsSnapshot {
  return {
    zohoMailAccountId: 'A1',
    zohoMailInboxFolderId: 'inbox-1',
    zohoMailReviewFolderId: 'review-1',
    zohoMailTicketedFolderId: 'ticketed-1',
    zohoMailSkippedFolderId: 'skipped-1',
    zohoDeskOrgId: 'org-1',
    zohoDeskDefaultDepartmentId: 'dept-1',
    openRouterModel: 'vendor/model-x',
    zohoVerifyFoldersOnBoot: true,
    openRouterVerifyModelOnBoot: true,
    version: 1,
    resolvedFrom: {},
    ...overrides,
  } as unknown as SettingsSnapshot;
}

describe('ReadinessService', () => {
  let service: ReadinessService;
  let snapshot: SettingsSnapshot;
  let snapshotFn: jest.Mock<Promise<SettingsSnapshot>, []>;
  let verifyFolders: jest.Mock<
    Promise<FolderVerification>,
    [MailFolderSettings]
  >;
  let verifyModel: jest.Mock<Promise<ModelVerification>, [string]>;
  let setSettingsReady: jest.Mock;
  let recordSettingsProblem: jest.Mock;

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date('2026-07-28T10:00:00.000Z') });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    snapshot = configuredSnapshot();
    snapshotFn = jest.fn(() => Promise.resolve(snapshot));
    verifyFolders = jest.fn<Promise<FolderVerification>, [MailFolderSettings]>(
      () => Promise.resolve({ ok: true }),
    );
    verifyModel = jest.fn<Promise<ModelVerification>, [string]>(() =>
      Promise.resolve({ supported: true }),
    );
    setSettingsReady = jest.fn();
    recordSettingsProblem = jest.fn();

    const moduleRef = await Test.createTestingModule({
      providers: [
        ReadinessService,
        { provide: SettingsService, useValue: { snapshot: snapshotFn } },
        { provide: ZohoMailClient, useValue: { verifyFolders } },
        {
          provide: OpenRouterClient,
          useValue: { verifyModelSupportsStructuredOutputs: verifyModel },
        },
        {
          provide: MetricsService,
          useValue: { setSettingsReady, recordSettingsProblem },
        },
      ],
    }).compile();

    service = moduleRef.get(ReadinessService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('πλήρως ρυθμισμένο σύστημα', () => {
    it('είναι ready χωρίς κανένα πρόβλημα', async () => {
      await expect(service.check()).resolves.toEqual({
        ready: true,
        problems: [],
      });
      await expect(service.isReady()).resolves.toBe(true);
    });
  });

  describe('υποχρεωτικές ρυθμίσεις που λείπουν', () => {
    beforeEach(() => {
      snapshot = configuredSnapshot({
        zohoMailAccountId: undefined,
        openRouterModel: '   ',
      });
    });

    it('βγάζει ένα MISSING_SETTING ανά ρύθμιση που λείπει', async () => {
      const { ready, problems } = await service.check();

      expect(ready).toBe(false);
      expect(problems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'MISSING_SETTING',
            setting: 'zohoMailAccountId',
          }),
          expect.objectContaining({
            code: 'MISSING_SETTING',
            setting: 'openRouterModel',
          }),
        ]),
      );
      expect(problems).toHaveLength(2);
    });

    it('ονομάζει και τη μεταβλητή του .env, ώστε να διορθώνεται κι από εκεί', async () => {
      const { problems } = await service.check();

      expect(problems[0].detail).toContain('ZOHO_MAIL_ACCOUNT_ID');
    });

    it('δεν χτυπά ούτε το Zoho ούτε το OpenRouter όσο λείπουν IDs', async () => {
      await service.check();

      expect(verifyFolders).not.toHaveBeenCalled();
      expect(verifyModel).not.toHaveBeenCalled();
    });
  });

  /** Ό,τι ακριβώς κρασάριζε το boot πριν το D18 — τώρα γίνεται problem. */
  describe('φάκελοι (D15)', () => {
    it('βγάζει FOLDER_NOT_FOUND όταν ένα folder id δεν υπάρχει στον λογαριασμό', async () => {
      verifyFolders.mockResolvedValue({
        ok: false,
        reason: 'missing',
        missing: ['zohoMailReviewFolderId'],
        detail: 'zohoMailReviewFolderId (ZOHO_MAIL_REVIEW_FOLDER_ID)="λάθος"',
      });

      const { ready, problems } = await service.check();

      expect(ready).toBe(false);
      expect(problems).toEqual([
        {
          code: 'FOLDER_NOT_FOUND',
          setting: 'zohoMailReviewFolderId',
          detail: expect.stringContaining('ZOHO_MAIL_REVIEW_FOLDER_ID') as
            string | undefined,
        },
      ]);
    });

    it('περνά στον έλεγχο τα τέσσερα folder IDs του snapshot', async () => {
      await service.check();

      expect(verifyFolders).toHaveBeenCalledWith(
        expect.objectContaining({
          zohoMailInboxFolderId: 'inbox-1',
          zohoMailReviewFolderId: 'review-1',
          zohoMailTicketedFolderId: 'ticketed-1',
          zohoMailSkippedFolderId: 'skipped-1',
        }),
      );
    });

    it('δεν χτυπά το OpenRouter όταν οι φάκελοι έχουν ήδη πρόβλημα', async () => {
      verifyFolders.mockResolvedValue({
        ok: false,
        reason: 'missing',
        missing: ['zohoMailInboxFolderId'],
        detail: 'λείπει',
      });

      await service.check();

      expect(verifyModel).not.toHaveBeenCalled();
    });

    it('παραλείπει τον έλεγχο όταν το zohoVerifyFoldersOnBoot είναι κλειστό', async () => {
      snapshot = configuredSnapshot({ zohoVerifyFoldersOnBoot: false });

      await expect(service.check()).resolves.toMatchObject({ ready: true });
      expect(verifyFolders).not.toHaveBeenCalled();
    });

    it('αποτυχία δικτύου γίνεται problem, όχι exception', async () => {
      verifyFolders.mockResolvedValue({
        ok: false,
        reason: 'unreachable',
        detail: 'το Zoho Mail δεν απάντησε',
      });

      const { ready, problems } = await service.check();

      expect(ready).toBe(false);
      expect(problems[0].code).toBe('FOLDER_NOT_FOUND');
    });

    it('απρόβλεπτο exception του client γίνεται κι αυτό problem', async () => {
      verifyFolders.mockRejectedValue(new Error('boom'));

      await expect(service.check()).resolves.toMatchObject({ ready: false });
    });
  });

  /** Ό,τι ακριβώς κρασάριζε το boot πριν το D18 — τώρα γίνεται problem. */
  describe('μοντέλο (D10)', () => {
    it('βγάζει MODEL_UNSUPPORTED όταν λείπει το structured_outputs', async () => {
      verifyModel.mockResolvedValue({
        supported: false,
        reason: 'unsupported',
        detail: 'δεν υποστηρίζει structured_outputs',
      });

      const { ready, problems } = await service.check();

      expect(ready).toBe(false);
      expect(problems).toEqual([
        {
          code: 'MODEL_UNSUPPORTED',
          setting: 'openRouterModel',
          detail: expect.stringContaining('structured_outputs') as
            string | undefined,
        },
      ]);
    });

    it('ελέγχει το μοντέλο του snapshot', async () => {
      await service.check();

      expect(verifyModel).toHaveBeenCalledWith('vendor/model-x');
    });

    it('παραλείπει τον έλεγχο όταν το openRouterVerifyModelOnBoot είναι κλειστό', async () => {
      snapshot = configuredSnapshot({ openRouterVerifyModelOnBoot: false });

      await expect(service.check()).resolves.toMatchObject({ ready: true });
      expect(verifyModel).not.toHaveBeenCalled();
    });

    it('αποτυχία δικτύου γίνεται problem, όχι exception', async () => {
      verifyModel.mockResolvedValue({
        supported: false,
        reason: 'unreachable',
        detail: 'το OpenRouter δεν απάντησε',
      });

      const { ready, problems } = await service.check();

      expect(ready).toBe(false);
      expect(problems[0].code).toBe('MODEL_UNSUPPORTED');
    });

    it('απρόβλεπτο exception του client γίνεται κι αυτό problem', async () => {
      verifyModel.mockRejectedValue(new Error('boom'));

      await expect(service.check()).resolves.toMatchObject({ ready: false });
    });
  });

  /**
   * Χωρίς cache ο poller θα έκανε δύο δικτυακές κλήσεις κάθε 90'' και ο worker
   * δύο ανά job — για μια απάντηση που αλλάζει μόνο όταν αλλάξουν οι ρυθμίσεις.
   */
  describe('cache', () => {
    it('δεν ξαναχτυπά τα εξωτερικά APIs μέσα στο παράθυρο των 30 δευτερολέπτων', async () => {
      await service.check();
      await service.check();
      await service.isReady();

      expect(verifyFolders).toHaveBeenCalledTimes(1);
      expect(verifyModel).toHaveBeenCalledTimes(1);
    });

    it('ξαναελέγχει μόλις λήξει το παράθυρο', async () => {
      await service.check();
      jest.advanceTimersByTime(READINESS_CACHE_TTL_MS + 1);
      await service.check();

      expect(verifyFolders).toHaveBeenCalledTimes(2);
    });

    it('ακυρώνεται μόλις γραφτούν ρυθμίσεις — καμία αναμονή TTL, κανένα restart', async () => {
      snapshot = configuredSnapshot({ zohoMailAccountId: undefined });
      await expect(service.isReady()).resolves.toBe(false);

      // Ο διαχειριστής συμπλήρωσε τη ρύθμιση: νέο version, νέο αποτέλεσμα.
      snapshot = configuredSnapshot({ version: 2 });

      await expect(service.isReady()).resolves.toBe(true);
    });

    it('το invalidate() ξαναρχίζει τους ελέγχους χωρίς να περιμένει το TTL', async () => {
      await service.check();
      service.invalidate();
      await service.check();

      expect(verifyFolders).toHaveBeenCalledTimes(2);
    });

    it('ταυτόχρονες κλήσεις καταλήγουν σε έναν μόνο έλεγχο', async () => {
      await Promise.all([service.check(), service.check(), service.isReady()]);

      expect(verifyFolders).toHaveBeenCalledTimes(1);
    });
  });

  describe('μετρικές', () => {
    it('γράφει triage_settings_ready=1 όταν όλα είναι εντάξει', async () => {
      await service.check();

      expect(setSettingsReady).toHaveBeenCalledWith(true);
      expect(recordSettingsProblem).not.toHaveBeenCalled();
    });

    it('γράφει 0 και μετράει κάθε πρόβλημα ανά code', async () => {
      snapshot = configuredSnapshot({ zohoDeskOrgId: undefined });

      await service.check();

      expect(setSettingsReady).toHaveBeenCalledWith(false);
      expect(recordSettingsProblem).toHaveBeenCalledWith('MISSING_SETTING');
    });
  });

  describe('ανθεκτικότητα', () => {
    it('δεν πετά ούτε όταν οι ίδιες οι ρυθμίσεις δεν διαβάζονται', async () => {
      snapshotFn.mockRejectedValue(new Error('η Mongo δεν απαντά'));

      await expect(service.check()).resolves.toMatchObject({ ready: false });
      await expect(service.isReady()).resolves.toBe(false);
    });
  });
});
