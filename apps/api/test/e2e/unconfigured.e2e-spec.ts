import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DelayedError, Job } from 'bullmq';
import { Server } from 'http';
import request from 'supertest';
import { App } from 'supertest/types';

import { AppModule } from '../../src/app.module';
import { OpenRouterClient } from '../../src/classification/llm/openrouter.client';
import { AppConfigService } from '../../src/config/app-config.service';
import { SettingsService } from '../../src/config/settings.service';
import { MissingSettingError } from '../../src/config/settings.types';
import type { SettingsSnapshot } from '../../src/config/settings.types';
import { PollerService } from '../../src/ingestion/poller.service';
import { TriageProcessor } from '../../src/processing/triage.processor';
import {
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from '../../src/queue/queue.constants';
import { ZohoMailClient } from '../../src/zoho/mail/zoho-mail.client';

/** Το σχήμα της απάντησης του Terminus, όσο χρειάζεται εδώ. */
interface HealthBody {
  status: string;
  details: Record<string, { status: string }>;
  error?: Record<string, { status: string; problems?: unknown[] }>;
}

const bodyOf = (response: { body: unknown }): HealthBody =>
  response.body as HealthBody;

/** Οι λειτουργικές ρυθμίσεις, με ή χωρίς τις υποχρεωτικές. */
function snapshotOf(options: {
  configured: boolean;
  version: number;
}): SettingsSnapshot {
  const required = options.configured
    ? {
        zohoMailAccountId: 'A1',
        zohoMailInboxFolderId: 'inbox-1',
        zohoMailReviewFolderId: 'review-1',
        zohoMailTicketedFolderId: 'ticketed-1',
        zohoMailSkippedFolderId: 'skipped-1',
        zohoDeskOrgId: 'org-1',
        zohoDeskDefaultDepartmentId: 'dept-1',
        openRouterModel: 'vendor/model-x',
      }
    : {};

  return {
    ...required,
    // Τα δύο flags μένουν **ανοιχτά**: το test περνά από τους ίδιους ελέγχους
    // D15/D10 που πριν κρασάριζαν το boot — απλώς με stubbed clients, ώστε να
    // μη χρειάζεται δίκτυο.
    zohoVerifyFoldersOnBoot: true,
    openRouterVerifyModelOnBoot: true,
    openRouterAppTitle: 'zoho-triage-e2e',
    openRouterEnablePromptCache: false,
    shadowMode: true,
    pollerEnabled: true,
    // Μεγάλη περίοδος: τον κύκλο τον καλεί το test, όχι ο scheduler.
    pollIntervalSeconds: 3_600,
    pollPageSize: 50,
    pollMaxPages: 1,
    pollOverlapMinutes: 10,
    claimReaperStaleMinutes: 15,
    claimReaperMaxAttempts: 5,
    maxContentChars: 6_000,
    blockedDomains: [],
    dropSenders: [],
    metricsRequireAuth: false,
    llmSupportConfidenceThreshold: 0.75,
    llmNotSupportConfidenceThreshold: 0.85,
    llmCircuitBreakerFailures: 5,
    llmCircuitBreakerCooldownMs: 600_000,
    version: options.version,
    resolvedFrom: {},
  } as unknown as SettingsSnapshot;
}

/**
 * Το acceptance του D18: **η εφαρμογή σηκώνεται αρύθμιστη.**
 *
 * Μέχρι το T29 ένα deployment χωρίς folder id (D15) ή με μοντέλο χωρίς
 * structured outputs (D10) δεν σηκωνόταν καθόλου — δηλαδή δεν σηκωνόταν ούτε
 * το API που θα διόρθωνε τη ρύθμιση που το εμπόδιζε. Εδώ ελέγχεται ολόκληρη η
 * αλυσίδα πάνω στο πραγματικό `AppModule`: boot, `/health`, `/health/ready`,
 * poller, μετρικές — και η άρση του gate **χωρίς restart**.
 */
describe('Αρύθμιστη εφαρμογή (e2e)', () => {
  let app: INestApplication<App>;
  const httpServer = (): Server => app.getHttpServer() as Server;

  /** Οι ρυθμίσεις που «βλέπει» η εφαρμογή τώρα — το test τις αλλάζει ζωντανά. */
  let current: SettingsSnapshot;

  let listMessages: jest.Mock;
  let listFolders: jest.Mock;
  let moveToFolder: jest.Mock;
  let markAsRead: jest.Mock;
  let verifyFolders: jest.Mock;
  let verifyModel: jest.Mock;

  beforeAll(async () => {
    current = snapshotOf({ configured: false, version: 1 });

    listMessages = jest.fn().mockResolvedValue([]);
    listFolders = jest.fn().mockResolvedValue([]);
    moveToFolder = jest.fn().mockResolvedValue(undefined);
    markAsRead = jest.fn().mockResolvedValue(undefined);
    verifyFolders = jest.fn().mockResolvedValue({ ok: true });
    verifyModel = jest.fn().mockResolvedValue({ supported: true });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Ο `SettingsService` είναι η μοναδική πηγή των λειτουργικών ρυθμίσεων
      // (D17): αντικαθιστώντας τον, στήνουμε ένα πραγματικά αρύθμιστο instance
      // χωρίς να πειράξουμε ούτε το `.env` ούτε τη βάση.
      .overrideProvider(SettingsService)
      .useValue({
        snapshot: () => Promise.resolve(current),
        missingRequired: () => Promise.resolve([]),
        version: () => Promise.resolve(current.version),
      })
      // Κανένα δίκτυο: οι stubs αποδεικνύουν ταυτόχρονα ότι **καμία** κλήση
      // Zoho δεν φεύγει όσο λείπουν ρυθμίσεις.
      .overrideProvider(ZohoMailClient)
      .useValue({
        listMessages,
        listFolders,
        moveToFolder,
        markAsRead,
        verifyFolders,
      })
      .overrideProvider(OpenRouterClient)
      .useValue({ verifyModelSupportsStructuredOutputs: verifyModel })
      .compile();

    app = moduleFixture.createNestApplication();

    // Αυτό είναι το test: πριν το D18 το `init()` πετούσε εδώ.
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app.close();
  }, 30_000);

  const metrics = async (): Promise<string> =>
    (await request(httpServer()).get('/metrics')).text;

  describe('όσο λείπουν ρυθμίσεις', () => {
    it('σηκώνεται χωρίς να κρασάρει', () => {
      expect(app).toBeDefined();
    });

    it('το /health απαντά 200 — αρύθμιστο δεν σημαίνει νεκρό', async () => {
      const response = await request(httpServer()).get('/health');

      expect(response.status).toBe(200);
      expect(bodyOf(response).status).toBe('ok');
    });

    it('το /health/ready απαντά 503 με τη λίστα των ελλείψεων', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(503);
      expect(bodyOf(response).error?.['settings'].status).toBe('down');

      const problems = bodyOf(response).error?.['settings'].problems ?? [];
      expect(problems.length).toBeGreaterThan(0);
      expect(JSON.stringify(problems)).toContain('MISSING_SETTING');
      expect(JSON.stringify(problems)).toContain('zohoMailAccountId');
    });

    it('ο poller δεν κάνει καμία κλήση προς το Zoho', async () => {
      await app.get(PollerService).pollOnce();

      expect(listMessages).not.toHaveBeenCalled();
      expect(listFolders).not.toHaveBeenCalled();
      expect(moveToFolder).not.toHaveBeenCalled();
      // Ούτε καν ο έλεγχος φακέλων: το readiness σταματά στην πρώτη ομάδα.
      expect(verifyFolders).not.toHaveBeenCalled();
    });

    /**
     * Το `MissingSettingError` (T28) είναι το **τελευταίο** δίχτυ, όχι το
     * πρώτο: αν ένα job το συναντήσει, το gate έχει κενό. Εδώ ελέγχεται ότι το
     * job αναβάλλεται πριν φτάσει σε οποιοδήποτε `requireSetting`.
     */
    it('κανένα MissingSettingError δεν διαφεύγει — το job αναβάλλεται πρώτα', async () => {
      const moveToDelayed = jest.fn<
        Promise<void>,
        [number, string | undefined]
      >(() => Promise.resolve());
      const job = {
        id: 'job-1',
        name: TRIAGE_QUEUE_NAME,
        data: { zohoMessageId: 'msg-1' },
        attemptsMade: 0,
        moveToDelayed,
      } as unknown as Job<TriageJobData>;

      const thrown: unknown = await app
        .get(TriageProcessor)
        .process(job, 'token-1')
        .then(() => null)
        .catch((error: unknown) => error);

      expect(thrown).toBeInstanceOf(DelayedError);
      expect(thrown).not.toBeInstanceOf(MissingSettingError);
      expect(moveToDelayed).toHaveBeenCalledTimes(1);
      // Καμία κλήση Zoho: η pipeline δεν ξεκίνησε καν.
      expect(listMessages).not.toHaveBeenCalled();
    });

    it('η κατάσταση εκτίθεται ως μετρική, ώστε να σηκώνει alert', async () => {
      expect(await metrics()).toMatch(/^triage_settings_ready 0$/m);
      expect(await metrics()).toMatch(
        /^triage_settings_problems\{code="MISSING_SETTING"\} [1-9]/m,
      );
    });

    it('τα /admin/* παραμένουν προσβάσιμα — αλλιώς δεν υπάρχει τρόπος διόρθωσης', async () => {
      const token = app.get(AppConfigService).adminBearerToken;
      const response = await request(httpServer())
        .get('/admin/shadow-report')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
    });
  });

  describe('μόλις συμπληρωθούν οι ρυθμίσεις', () => {
    beforeAll(() => {
      // Καμία επανεκκίνηση: αλλάζει μόνο η απάντηση του `SettingsService`,
      // ακριβώς όπως θα συνέβαινε μετά από ένα `PUT /admin/settings` (T31).
      current = snapshotOf({ configured: true, version: 2 });
    });

    it('το /health/ready γίνεται 200 χωρίς restart', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(200);
      expect(bodyOf(response).details.settings.status).toBe('up');
    });

    it('τρέχουν πλέον και οι δύο έλεγχοι που πριν κρασάριζαν το boot', () => {
      expect(verifyFolders).toHaveBeenCalledTimes(1);
      expect(verifyModel).toHaveBeenCalledWith('vendor/model-x');
    });

    it('ο poller ξεκινά να σαρώνει, χωρίς restart', async () => {
      await app.get(PollerService).pollOnce();

      expect(listMessages).toHaveBeenCalled();
    });

    it('η μετρική γυρίζει στο 1', async () => {
      expect(await metrics()).toMatch(/^triage_settings_ready 1$/m);
    });
  });

  /**
   * D24: το acceptance του «φάκελος **ή** ετικέτα, ανά απόφαση». Με τους τρεις
   * φακέλους-προορισμούς `required: true` αυτή η ρύθμιση θα έμενε για πάντα
   * UNCONFIGURED, χωρίς να υπάρχει τιμή που να την ξεκλειδώνει.
   */
  describe('έκβαση με ετικέτα αντί για φάκελο', () => {
    beforeAll(() => {
      const labelled = snapshotOf({ configured: true, version: 3 }) as Record<
        string,
        unknown
      >;
      for (const outcome of ['Review', 'Ticketed', 'Skipped']) {
        labelled[`zohoMail${outcome}Disposition`] = 'label';
        labelled[`zohoMail${outcome}LabelId`] = `LBL-${outcome}`;
        delete labelled[`zohoMail${outcome}FolderId`];
      }
      current = labelled as unknown as SettingsSnapshot;
      verifyFolders.mockClear();
    });

    it('το /health/ready μένει 200 χωρίς κανέναν φάκελο-προορισμό', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(200);
      expect(bodyOf(response).details.settings.status).toBe('up');
    });

    it('ο έλεγχος φακέλων ρωτά μόνο για τα εισερχόμενα', () => {
      const [passed] = verifyFolders.mock.calls[0] as [Record<string, unknown>];

      expect(passed).toMatchObject({ zohoMailInboxFolderId: 'inbox-1' });
      expect(passed).not.toHaveProperty('zohoMailReviewFolderId');
      expect(passed).not.toHaveProperty('zohoMailTicketedFolderId');
      expect(passed).not.toHaveProperty('zohoMailSkippedFolderId');
    });
  });

  /** Η αντίστροφη κατεύθυνση: έκβαση που ζητά προορισμό τον οποίο δεν έχει. */
  describe('έκβαση χωρίς προορισμό', () => {
    beforeAll(() => {
      const broken = snapshotOf({ configured: true, version: 4 }) as Record<
        string,
        unknown
      >;
      broken.zohoMailSkippedDisposition = 'label';
      current = broken as unknown as SettingsSnapshot;
    });

    it('το /health/ready γυρίζει 503 με DISPOSITION_TARGET_MISSING', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(503);
      const problems = bodyOf(response).error?.['settings'].problems ?? [];
      expect(JSON.stringify(problems)).toContain('DISPOSITION_TARGET_MISSING');
      expect(JSON.stringify(problems)).toContain('zohoMailSkippedLabelId');
    });

    it('ο poller σταματά ξανά, χωρίς restart', async () => {
      listMessages.mockClear();

      await app.get(PollerService).pollOnce();

      expect(listMessages).not.toHaveBeenCalled();
    });
  });
});
