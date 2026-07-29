import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';

import { ReadinessService } from '../config/readiness.service';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { MetricsService } from '../metrics/metrics.service';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import { MailMessageSummary } from '../processing/pipeline.types';
import { TRIAGE_QUEUE, TRIAGE_QUEUE_NAME } from '../queue/queue.constants';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import { ClaimReaperService } from './claim-reaper.service';
import { IngestionModule } from './ingestion.module';
import { POLL_INTERVAL_NAME, PollerService } from './poller.service';
import { WatermarkStore } from './watermark.store';

/**
 * Αδειάζει την ουρά των microtasks. Ο κύκλος έχει πολλά διαδοχικά `await`
 * (ρυθμίσεις → gate ετοιμότητας → lock), και ένας μετρημένος αριθμός από
 * `await Promise.resolve()` θα έσπαγε κάθε φορά που προστίθεται ένα ακόμη.
 */
const flushMicrotasks = async (times = 10): Promise<void> => {
  for (let tick = 0; tick < times; tick += 1) {
    await Promise.resolve();
  }
};

/** Promise που το test ελέγχει πότε θα λυθεί — για κύκλους «εν εξελίξει». */
const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolveFn) => {
    resolve = resolveFn;
  });
  return { promise, resolve };
};

const INBOX_FOLDER_ID = 'inbox-1';
const POLL_INTERVAL_SECONDS = 90;
const POLL_PAGE_SIZE = 50;
const POLL_MAX_PAGES = 10;
const POLL_OVERLAP_MINUTES = 10;

const MINUTE_MS = 60_000;

/** Σταθερή «τώρα» ώστε τα κατώφλια να είναι ντετερμινιστικά. */
const NOW_MS = new Date('2026-07-27T12:00:00.000Z').getTime();

const LOCK_TOKEN = 'lock-token-1';

/** Ένα summary· `index` 0 = το νεότερο μήνυμα του φακέλου. */
const summaryAt = (index: number, receivedTime: Date): MailMessageSummary => ({
  messageId: `msg-${index}`,
  folderId: INBOX_FOLDER_ID,
  fromAddress: `buyer${index}@example.com`,
  subject: 'Ενδιαφέρομαι για το όχημα',
  receivedTime,
});

/** `count` μηνύματα σε φθίνουσα σειρά χρόνου, ένα ανά λεπτό. */
const descendingMessages = (count: number): MailMessageSummary[] =>
  Array.from({ length: count }, (_, index) =>
    summaryAt(index, new Date(NOW_MS - index * MINUTE_MS)),
  );

describe('PollerService', () => {
  let service: PollerService;

  let listMessages: jest.Mock;
  let acquireLock: jest.Mock;
  let releaseLock: jest.Mock;
  let getWatermark: jest.Mock;
  let setWatermark: jest.Mock;
  let claim: jest.Mock;
  let queueAdd: jest.Mock;
  let recordPollCycle: jest.Mock;
  let addInterval: jest.Mock;
  let deleteInterval: jest.Mock;
  let doesExist: jest.Mock;
  let isReady: jest.Mock<Promise<boolean>, []>;

  let settings: {
    pollIntervalSeconds: number;
    pollPageSize: number;
    pollMaxPages: number;
    pollOverlapMinutes: number;
    zohoMailInboxFolderId: string;
    shadowMode: boolean;
    pollerEnabled: boolean;
  };

  /** Ο mock του Mail API σερβίρει σελίδες πάνω από έναν πίνακα. */
  const servePages = (messages: MailMessageSummary[]): void => {
    listMessages.mockImplementation(
      (params: { start: number; limit: number }) =>
        Promise.resolve(
          messages.slice(params.start - 1, params.start - 1 + params.limit),
        ),
    );
  };

  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW_MS });

    settings = {
      pollIntervalSeconds: POLL_INTERVAL_SECONDS,
      pollPageSize: POLL_PAGE_SIZE,
      pollMaxPages: POLL_MAX_PAGES,
      pollOverlapMinutes: POLL_OVERLAP_MINUTES,
      zohoMailInboxFolderId: INBOX_FOLDER_ID,
      shadowMode: false,
      pollerEnabled: true,
    };

    listMessages = jest.fn().mockResolvedValue([]);
    acquireLock = jest.fn().mockResolvedValue(LOCK_TOKEN);
    releaseLock = jest.fn().mockResolvedValue(undefined);
    getWatermark = jest.fn().mockResolvedValue(null);
    setWatermark = jest.fn().mockResolvedValue(undefined);
    claim = jest.fn().mockResolvedValue(true);
    queueAdd = jest.fn().mockResolvedValue(undefined);
    recordPollCycle = jest.fn();
    addInterval = jest.fn();
    deleteInterval = jest.fn();
    doesExist = jest.fn().mockReturnValue(true);
    isReady = jest.fn(() => Promise.resolve(true));

    const moduleRef = await Test.createTestingModule({
      providers: [
        PollerService,
        { provide: ZohoMailClient, useValue: { listMessages } },
        {
          provide: WatermarkStore,
          useValue: { acquireLock, releaseLock, getWatermark, setWatermark },
        },
        { provide: ProcessedMessageRepository, useValue: { claim } },
        { provide: TRIAGE_QUEUE, useValue: { add: queueAdd } },
        {
          // Οι ρυθμίσεις διαβάζονται ανά κύκλο: αλλαγή στη βάση πρέπει να
          // πιάνει χωρίς restart (D17).
          provide: SettingsService,
          useValue: {
            snapshot: () =>
              Promise.resolve(settings as unknown as SettingsSnapshot),
          },
        },
        { provide: MetricsService, useValue: { recordPollCycle } },
        { provide: ReadinessService, useValue: { isReady } },
        {
          provide: SchedulerRegistry,
          useValue: { addInterval, deleteInterval, doesExist },
        },
      ],
    }).compile();

    service = moduleRef.get(PollerService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('POLLER_ENABLED', () => {
    it('δηλώνει τον κύκλο στον scheduler όταν ο poller είναι ενεργός', async () => {
      await service.onModuleInit();

      expect(addInterval).toHaveBeenCalledWith(
        POLL_INTERVAL_NAME,
        expect.anything(),
      );
    });

    it('δεν δηλώνει κανέναν κύκλο όταν ο poller είναι απενεργοποιημένος', async () => {
      settings.pollerEnabled = false;

      await service.onModuleInit();

      expect(addInterval).not.toHaveBeenCalled();
    });

    it('δεν χτυπά το Zoho όταν ο poller είναι απενεργοποιημένος', async () => {
      settings.pollerEnabled = false;

      await service.onModuleInit();
      jest.advanceTimersByTime(POLL_INTERVAL_SECONDS * 1000 * 3);

      expect(listMessages).not.toHaveBeenCalled();
    });
  });

  /**
   * Το gate του D18: όσο λείπει έστω μία υποχρεωτική ρύθμιση, ο poller δεν
   * σαρώνει. Η παύση **δεν είναι επιλογή του χρήστη** (αυτό είναι το
   * `pollerEnabled`) αλλά συνέπεια κατάστασης, και αίρεται μόνη της.
   */
  describe('κατάσταση UNCONFIGURED (D18)', () => {
    it('δεν κάνει καμία κλήση προς το Zoho όταν λείπουν ρυθμίσεις', async () => {
      isReady.mockResolvedValue(false);

      await service.pollOnce();

      expect(listMessages).not.toHaveBeenCalled();
    });

    it('δεν πιάνει ούτε καν το lock — δεν μπλοκάρει τον στόλο για το τίποτα', async () => {
      isReady.mockResolvedValue(false);

      await service.pollOnce();

      expect(acquireLock).not.toHaveBeenCalled();
      expect(setWatermark).not.toHaveBeenCalled();
    });

    it('προειδοποιεί μία φορά ανά μετάβαση, όχι σε κάθε κύκλο', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      isReady.mockResolvedValue(false);

      await service.pollOnce();
      await service.pollOnce();
      await service.pollOnce();

      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('ξεχωρίζει το «λείπει ρύθμιση» από το «ο διαχειριστής το έσβησε»', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      isReady.mockResolvedValue(false);

      await service.pollOnce();

      expect(String(warn.mock.calls[0][0])).toMatch(/ρυθμίσ/);
      expect(String(warn.mock.calls[0][0])).not.toMatch(/pollerEnabled/);
    });

    it('ξαναρχίζει μόνος του μόλις συμπληρωθούν οι ρυθμίσεις — χωρίς restart', async () => {
      isReady.mockResolvedValue(false);
      await service.pollOnce();
      expect(listMessages).not.toHaveBeenCalled();

      isReady.mockResolvedValue(true);
      await service.pollOnce();

      expect(listMessages).toHaveBeenCalled();
    });
  });

  describe('paging', () => {
    it('βάζει στην ουρά και τα 120 μηνύματα, σε σελίδες των 50', async () => {
      getWatermark.mockResolvedValue(
        new Date(NOW_MS - 10 * 24 * 60 * MINUTE_MS),
      );
      servePages(descendingMessages(120));

      await service.pollOnce();

      const starts = (listMessages.mock.calls as [{ start: number }][]).map(
        ([params]) => params.start,
      );

      expect(queueAdd).toHaveBeenCalledTimes(120);
      expect(starts).toEqual([1, 51, 101, 151]);
      expect(listMessages).toHaveBeenCalledWith({
        folderId: INBOX_FOLDER_ID,
        start: 1,
        limit: POLL_PAGE_SIZE,
      });
    });

    it('σταματά το paging στο πρώτο μήνυμα παλαιότερο από το κατώφλι', async () => {
      // watermark 5' πριν, overlap 10' → κατώφλι 15' πριν.
      getWatermark.mockResolvedValue(new Date(NOW_MS - 5 * MINUTE_MS));
      servePages(descendingMessages(60));

      await service.pollOnce();

      // Τα μηνύματα 0..15 είναι >= κατώφλι· το 16 (16' πριν) το σταματά.
      expect(queueAdd).toHaveBeenCalledTimes(16);
      expect(listMessages).toHaveBeenCalledTimes(1);
    });
  });

  describe('claim πριν το enqueue', () => {
    it('περνά τα πεδία του summary και το shadowMode στο claim', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages(descendingMessages(1));

      await service.pollOnce();

      // Χωρίς zohoThreadId: το Zoho δεν το δίνει στο messages/view — το
      // συμπληρώνει το fetch-content stage από τα RFC 5322 headers.
      expect(claim).toHaveBeenCalledWith({
        zohoMessageId: 'msg-0',
        folderId: INBOX_FOLDER_ID,
        fromAddress: 'buyer0@example.com',
        subject: 'Ενδιαφέρομαι για το όχημα',
        receivedTime: new Date(NOW_MS),
        shadowMode: false,
      });
      expect(queueAdd).toHaveBeenCalledWith(
        TRIAGE_QUEUE_NAME,
        { zohoMessageId: 'msg-0' },
        { jobId: 'mail-msg-0' },
      );
    });

    /**
     * Τα messageId του Zoho είναι 19ψήφιοι αριθμοί και το BullMQ απορρίπτει
     * jobId που είναι ακέραιος (`Custom Id cannot be integers`). Ο έλεγχός του
     * είναι `${parseInt(id,10)} === id`, οπότε **μερικά** ids γλιτώνουν κατά
     * τύχη — όσα χάνουν ακρίβεια πάνω από το MAX_SAFE_INTEGER. Το bug
     * εμφανιζόταν σε περίπου ένα στα δύο email, και ένα αποτυχημένο enqueue
     * ρίχνει ολόκληρο τον κύκλο: το watermark δεν προχωρά ποτέ.
     */
    it('δεν στέλνει ποτέ jobId που το BullMQ θεωρεί ακέραιο', async () => {
      const zohoStyleId = '1785240308370141700';
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages([
        { ...summaryAt(0, new Date(NOW_MS)), messageId: zohoStyleId },
      ]);

      await service.pollOnce();

      const jobId = (queueAdd.mock.calls[0] as unknown[])[2] as {
        jobId: string;
      };

      expect(`${parseInt(jobId.jobId, 10)}`).not.toBe(jobId.jobId);
      expect(jobId.jobId).toContain(zohoStyleId);
    });

    it('κρατά το ωμό messageId στο σώμα του job, χωρίς prefix', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages(descendingMessages(1));

      await service.pollOnce();

      const payload = (queueAdd.mock.calls[0] as unknown[])[1];

      expect(payload).toEqual({ zohoMessageId: 'msg-0' });
    });

    it('δεν βάζει στην ουρά μήνυμα που έχει ήδη πιαστεί από άλλο instance', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages(descendingMessages(3));
      claim.mockImplementation((input: { zohoMessageId: string }) =>
        Promise.resolve(input.zohoMessageId !== 'msg-1'),
      );

      await service.pollOnce();

      expect(claim).toHaveBeenCalledTimes(3);
      expect(queueAdd).toHaveBeenCalledTimes(2);
      expect(queueAdd).not.toHaveBeenCalledWith(
        TRIAGE_QUEUE_NAME,
        { zohoMessageId: 'msg-1' },
        expect.anything(),
      );
    });
  });

  describe('distributed lock', () => {
    it('δεν αγγίζει καθόλου το Mail API όταν το lock το κρατά άλλο instance', async () => {
      acquireLock.mockResolvedValue(null);

      await service.pollOnce();

      expect(listMessages).not.toHaveBeenCalled();
      expect(queueAdd).not.toHaveBeenCalled();
      expect(setWatermark).not.toHaveBeenCalled();
      expect(releaseLock).not.toHaveBeenCalled();
    });

    it('ζητά lock με TTL τριπλάσιο του POLL_INTERVAL_SECONDS', async () => {
      await service.pollOnce();

      expect(acquireLock).toHaveBeenCalledWith(
        POLL_INTERVAL_SECONDS * 3 * 1000,
      );
    });
  });

  describe('watermark', () => {
    it('προχωρά το watermark στο μέγιστο receivedTime του κύκλου', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages(descendingMessages(3));

      await service.pollOnce();

      expect(setWatermark).toHaveBeenCalledWith(new Date(NOW_MS));
    });

    it('δεν προχωρά το watermark όταν ο κύκλος σκάει στη μέση, αλλά απελευθερώνει το lock', async () => {
      getWatermark.mockResolvedValue(
        new Date(NOW_MS - 10 * 24 * 60 * MINUTE_MS),
      );
      servePages(descendingMessages(120));
      queueAdd.mockRejectedValueOnce(new Error('Redis unreachable'));
      jest
        .spyOn(service['logger'], 'error')
        .mockImplementation(() => undefined);

      await service.pollOnce();

      expect(setWatermark).not.toHaveBeenCalled();
      expect(releaseLock).toHaveBeenCalledWith(LOCK_TOKEN);
    });

    it('υπολογίζει το μέγιστο receivedTime και από μηνύματα που ήταν ήδη πιασμένα', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      servePages(descendingMessages(3));
      // Το νεότερο μήνυμα το έχει ήδη πιάσει άλλο instance.
      claim.mockImplementation((input: { zohoMessageId: string }) =>
        Promise.resolve(input.zohoMessageId !== 'msg-0'),
      );

      await service.pollOnce();

      expect(setWatermark).toHaveBeenCalledWith(new Date(NOW_MS));
    });

    it('δεν γυρίζει το watermark πίσω όταν ο φάκελος έχει μόνο παλαιότερα μηνύματα', async () => {
      const previous = new Date(NOW_MS);
      getWatermark.mockResolvedValue(previous);
      servePages([summaryAt(0, new Date(NOW_MS - 5 * MINUTE_MS))]);

      await service.pollOnce();

      expect(setWatermark).not.toHaveBeenCalled();
    });
  });

  describe('cold start', () => {
    it('χωρίς watermark διαβάζει μόνο την πρώτη σελίδα', async () => {
      getWatermark.mockResolvedValue(null);
      servePages(descendingMessages(120));

      await service.pollOnce();

      expect(listMessages).toHaveBeenCalledTimes(1);
      expect(queueAdd).toHaveBeenCalledTimes(POLL_PAGE_SIZE);
    });

    it('χωρίς watermark θέτει watermark στο νεότερο μήνυμα της πρώτης σελίδας', async () => {
      getWatermark.mockResolvedValue(null);
      servePages(descendingMessages(120));

      await service.pollOnce();

      expect(setWatermark).toHaveBeenCalledWith(new Date(NOW_MS));
    });
  });

  describe('όριο σελίδων', () => {
    it('προειδοποιεί όταν εξαντλήσει το POLL_MAX_PAGES χωρίς να πιάσει το watermark', async () => {
      settings.pollMaxPages = 2;
      getWatermark.mockResolvedValue(
        new Date(NOW_MS - 10 * 24 * 60 * MINUTE_MS),
      );
      servePages(descendingMessages(300));
      const warn = jest
        .spyOn(service['logger'], 'warn')
        .mockImplementation(() => undefined);

      await service.pollOnce();

      expect(listMessages).toHaveBeenCalledTimes(2);
      expect(queueAdd).toHaveBeenCalledTimes(100);
      expect(warn).toHaveBeenCalledTimes(1);
      const [warnMessage] = warn.mock.calls[0] as [string];
      expect(warnMessage).toContain('100');
    });

    it('δεν προειδοποιεί όταν το όριο σελίδων συνέπεσε με το τέλος του φακέλου', async () => {
      settings.pollMaxPages = 2;
      getWatermark.mockResolvedValue(
        new Date(NOW_MS - 10 * 24 * 60 * MINUTE_MS),
      );
      // 80 μηνύματα: η δεύτερη σελίδα γυρίζει 30 — δεν έμεινε backlog πίσω.
      servePages(descendingMessages(80));
      const warn = jest
        .spyOn(service['logger'], 'warn')
        .mockImplementation(() => undefined);

      await service.pollOnce();

      expect(queueAdd).toHaveBeenCalledTimes(80);
      expect(warn).not.toHaveBeenCalled();
    });

    it('δεν προειδοποιεί όταν το paging σταμάτησε κανονικά στο watermark', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 5 * MINUTE_MS));
      servePages(descendingMessages(60));
      const warn = jest
        .spyOn(service['logger'], 'warn')
        .mockImplementation(() => undefined);

      await service.pollOnce();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('επικάλυψη κύκλων στο ίδιο instance', () => {
    it('δεν ξεκινά δεύτερο κύκλο όσο τρέχει ο προηγούμενος', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      const pending = deferred<MailMessageSummary[]>();
      listMessages.mockReturnValue(pending.promise);

      const first = service.pollOnce();
      // Ο κύκλος διαβάζει ρυθμίσεις, περνά το gate και μετά ζητά lock.
      await flushMicrotasks();

      await service.pollOnce();

      expect(acquireLock).toHaveBeenCalledTimes(1);
      expect(listMessages).toHaveBeenCalledTimes(1);

      pending.resolve([]);
      await first;
    });
  });

  describe('χρονισμός κύκλου', () => {
    it('καταχωρεί interval ίσο με POLL_INTERVAL_SECONDS στο boot', async () => {
      await service.onModuleInit();

      expect(addInterval).toHaveBeenCalledWith(
        POLL_INTERVAL_NAME,
        expect.anything(),
      );
      expect(jest.getTimerCount()).toBe(1);
    });

    it('τρέχει κύκλο όταν περάσει το POLL_INTERVAL_SECONDS', async () => {
      await service.onModuleInit();

      jest.advanceTimersByTime(POLL_INTERVAL_SECONDS * 1000);
      await flushMicrotasks();

      expect(acquireLock).toHaveBeenCalledTimes(1);
    });

    it('καταγράφει τη διάρκεια του κύκλου στις μετρικές', async () => {
      await service.pollOnce();

      const [durationMs] = recordPollCycle.mock.calls[0] as [number];

      expect(recordPollCycle).toHaveBeenCalledTimes(1);
      expect(typeof durationMs).toBe('number');
    });

    it('δεν καταγράφει μετρική κύκλου όταν δεν πήρε το lock', async () => {
      acquireLock.mockResolvedValue(null);

      await service.pollOnce();

      expect(recordPollCycle).not.toHaveBeenCalled();
    });
  });

  describe('αλλαγή του POLL_INTERVAL_SECONDS εν λειτουργία', () => {
    it('ξαναστήνει το interval όταν η ρύθμιση αλλάξει', async () => {
      await service.onModuleInit();
      addInterval.mockClear();

      settings.pollIntervalSeconds = 30;
      await service.pollOnce();

      expect(deleteInterval).toHaveBeenCalledWith(POLL_INTERVAL_NAME);
      expect(addInterval).toHaveBeenCalledWith(
        POLL_INTERVAL_NAME,
        expect.anything(),
      );
    });

    it('ο νέος κύκλος τρέχει με τη νέα περίοδο', async () => {
      await service.onModuleInit();

      settings.pollIntervalSeconds = 30;
      await service.pollOnce();
      acquireLock.mockClear();

      jest.advanceTimersByTime(30 * 1000);
      await flushMicrotasks();

      expect(acquireLock).toHaveBeenCalledTimes(1);
    });

    it('δεν αγγίζει το interval όταν η ρύθμιση δεν άλλαξε', async () => {
      await service.onModuleInit();
      addInterval.mockClear();

      await service.pollOnce();

      expect(deleteInterval).not.toHaveBeenCalled();
      expect(addInterval).not.toHaveBeenCalled();
    });

    it('δεν στήνει interval όταν ο poller δεν έχει ξεκινήσει καθόλου', async () => {
      settings.pollerEnabled = false;
      await service.onModuleInit();

      settings.pollIntervalSeconds = 30;
      await service.pollOnce();

      expect(addInterval).not.toHaveBeenCalled();
    });
  });

  describe('graceful shutdown', () => {
    it('σταματά το interval και δεν ξεκινά νέο κύκλο', async () => {
      await service.onModuleInit();

      await service.onModuleDestroy();
      await service.pollOnce();

      expect(deleteInterval).toHaveBeenCalledWith(POLL_INTERVAL_NAME);
      expect(acquireLock).not.toHaveBeenCalled();
      expect(listMessages).not.toHaveBeenCalled();
    });

    it('απελευθερώνει το lock του κύκλου που τρέχει τη στιγμή του shutdown', async () => {
      getWatermark.mockResolvedValue(new Date(NOW_MS - 60 * MINUTE_MS));
      const pending = deferred<MailMessageSummary[]>();
      listMessages.mockReturnValue(pending.promise);

      const cycle = service.pollOnce();
      await flushMicrotasks();

      await service.onModuleDestroy();

      expect(releaseLock).toHaveBeenCalledWith(LOCK_TOKEN);

      pending.resolve([]);
      await cycle;
    });
  });
});

/**
 * Δομικός έλεγχος του module — διαβάζει **μόνο** metadata, δεν στήνει
 * container: το `WatermarkStore` ανοίγει πραγματικό Redis connection στον
 * constructor του, οπότε ένα `.compile()` εδώ θα χτυπούσε δίκτυο.
 */
describe('IngestionModule', () => {
  const metadata = <T>(key: string): T[] =>
    (Reflect.getMetadata(key, IngestionModule) as T[]) ?? [];

  it('δηλώνει poller, watermark store και claim reaper ως providers', () => {
    const providers = metadata<unknown>('providers');

    expect(providers).toContain(PollerService);
    expect(providers).toContain(WatermarkStore);
    expect(providers).toContain(ClaimReaperService);
  });

  it('φορτώνει το ScheduleModule ώστε να δουλεύουν cron και interval', () => {
    const imports = metadata<{ module?: unknown }>('imports');

    expect(
      imports.some((imported) => imported?.module === ScheduleModule),
    ).toBe(true);
  });
});
