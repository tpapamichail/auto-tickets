import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Queue } from 'bullmq';

import { AppConfigService } from '../config/app-config.service';
import { MetricsService } from '../metrics/metrics.service';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import { MailMessageSummary } from '../processing/pipeline.types';
import {
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from '../queue/queue.constants';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import { WatermarkStore } from './watermark.store';

/**
 * Πόσες φορές το `POLL_INTERVAL_SECONDS` κρατά το lock. Το T12 άφησε ρητά
 * την απόφαση στον caller. Τρία intervals είναι αρκετά ώστε ένας αργός
 * κύκλος (π.χ. 10 σελίδες με αργό Zoho) να μη χάσει το lock ενώ ακόμη
 * δουλεύει, και αρκετά λίγα ώστε ένα instance που πέθανε βίαια (χωρίς να
 * τρέξει το `finally`) να μην μπλοκάρει τον στόλο πάνω από ~4,5 λεπτά.
 */
const LOCK_TTL_INTERVALS = 3;

/** Όνομα του interval στο `SchedulerRegistry` — μοναδικό ανά process. */
export const POLL_INTERVAL_NAME = 'poller:cycle';

/**
 * Prefix του BullMQ jobId. Υπάρχει επειδή το BullMQ απορρίπτει αριθμητικό
 * jobId και τα messageId του Zoho είναι 19ψήφιοι αριθμοί — δες `claimAndEnqueue`.
 */
export const TRIAGE_JOB_ID_PREFIX = 'mail-';

const MINUTE_MS = 60_000;

/**
 * Ο poller του Zoho Mail (T13).
 *
 * Σκανάρει τον φάκελο εισερχομένων, κάνει **claim πριν το enqueue** (D9) και
 * ενθέτει ένα triage job ανά νέο μήνυμα. Ο κανόνας που κυβερνά κάθε απόφαση
 * εδώ είναι «κανένα μήνυμα δεν χάνεται»: προτιμάμε πάντα να δούμε δύο φορές
 * ένα μήνυμα (το claim είναι idempotent) παρά μηδέν φορές.
 *
 * **Χρονισμός.** Το `@Cron` του `@nestjs/schedule` δέχεται μόνο σταθερά στο
 * decorator, ενώ το `POLL_INTERVAL_SECONDS` είναι env var — δεν υπάρχει τρόπος
 * να μπει εκεί χωρίς να γίνει η περίοδος hardcoded (ή να στρογγυλοποιηθεί σε
 * cron expression, που δεν εκφράζει π.χ. 90 δευτερόλεπτα). Γι' αυτό ο κύκλος
 * δηλώνεται δυναμικά στο `onModuleInit` ως `setInterval` καταχωρημένο στο
 * `SchedulerRegistry`: κρατά την τιμή του config, παραμένει ορατό/διαχειρίσιμο
 * από το Nest και καθαρίζεται ντετερμινιστικά στο shutdown. Ο `ClaimReaper`
 * (T14) μένει σε `@Cron` γιατί εκεί η περίοδος **είναι** σταθερή.
 *
 * Ο `pollOnce()` είναι public ώστε τα tests (και μελλοντικά ένα admin
 * endpoint) να τρέχουν έναν κύκλο χωρίς να περιμένουν τον scheduler.
 */
@Injectable()
export class PollerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PollerService.name);

  /**
   * Προστασία **εντός** instance: αν ένας κύκλος αργήσει περισσότερο από το
   * interval, το `setInterval` θα πυροδοτούσε δεύτερο ταυτόχρονο κύκλο. Το
   * Redis lock προστατεύει μεταξύ instances, όχι μέσα στο ίδιο process —
   * εκεί θα ήταν το ίδιο instance που κατέχει ήδη το lock.
   */
  private isRunning = false;

  /** Μετά το `onModuleDestroy` δεν ξεκινά κανένας νέος κύκλος. */
  private isShuttingDown = false;

  /** Το token του lock όσο τρέχει κύκλος — το χρειάζεται το shutdown. */
  private lockToken: string | null = null;

  constructor(
    private readonly mail: ZohoMailClient,
    private readonly watermarks: WatermarkStore,
    private readonly processedMessages: ProcessedMessageRepository,
    @Inject(TRIAGE_QUEUE) private readonly queue: Queue<TriageJobData>,
    private readonly config: AppConfigService,
    private readonly metrics: MetricsService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onModuleInit(): void {
    // `POLLER_ENABLED=false` σημαίνει «το instance δεν σαρώνει εισερχόμενα»:
    // ο worker, ο reaper και τα endpoints δουλεύουν κανονικά. Χρήσιμο σε e2e
    // και σε τοπικό τρέξιμο χωρίς έγκυρα credentials Zoho — αλλιώς το boot και
    // μόνο αρκεί για να χτυπηθεί το πραγματικό API.
    if (!this.config.pollerEnabled) {
      this.logger.warn(
        'Ο poller είναι απενεργοποιημένος (POLLER_ENABLED=false) — ' +
          'κανένας κύκλος σάρωσης δεν θα τρέξει.',
      );
      return;
    }

    const interval = setInterval(() => {
      void this.pollOnce();
    }, this.config.pollIntervalSeconds * 1000);

    this.scheduler.addInterval(POLL_INTERVAL_NAME, interval);
  }

  /**
   * Graceful shutdown (T24): κανένας νέος κύκλος και **καμία κράτηση του
   * lock**. Αν ένας κύκλος τρέχει τη στιγμή του shutdown, το lock του
   * απελευθερώνεται εδώ ώστε το επόμενο instance να μη χρειαστεί να περιμένει
   * ολόκληρο το TTL. Το `releaseLock` είναι token-matched, οπότε το διπλό
   * release (εδώ και στο `finally` του κύκλου) είναι ακίνδυνο no-op.
   */
  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;

    if (this.scheduler.doesExist('interval', POLL_INTERVAL_NAME)) {
      this.scheduler.deleteInterval(POLL_INTERVAL_NAME);
    }

    const token = this.lockToken;
    if (token !== null) {
      this.lockToken = null;
      await this.watermarks.releaseLock(token);
    }
  }

  /**
   * Ένας πλήρης κύκλος. **Δεν πετά ποτέ**: ένα σφάλμα εδώ έρχεται από
   * `setInterval` (unhandled rejection → κατάρρευση του process). Λογάρεται
   * και ο επόμενος κύκλος ξαναπροσπαθεί — με το watermark αμετακίνητο, οπότε
   * ό,τι δεν προλάβαμε θα ξαναδιαβαστεί.
   */
  async pollOnce(): Promise<void> {
    if (this.isShuttingDown) {
      this.logger.debug('Ο poller τερματίζει — ο κύκλος παραλείπεται.');
      return;
    }

    if (this.isRunning) {
      this.logger.debug(
        'Ο προηγούμενος κύκλος poll τρέχει ακόμη — ο νέος παραλείπεται.',
      );
      return;
    }

    this.isRunning = true;
    try {
      // `debug` και όχι `warn`: σε στόλο με πολλά instances το κλειδωμένο
      // lock είναι η **κανονική** κατάσταση, όχι πρόβλημα.
      const token = await this.watermarks.acquireLock(this.lockTtlMs);
      if (token === null) {
        this.logger.debug(
          'Ο κύκλος poll παραλείπεται: το lock το κρατά άλλο instance.',
        );
        return;
      }

      this.lockToken = token;
      const startedAt = Date.now();
      try {
        await this.runCycle();
      } catch (error) {
        // Το watermark **δεν** έχει προχωρήσει (το `setWatermark` είναι το
        // τελευταίο βήμα του `runCycle`), άρα τίποτα δεν χάνεται.
        this.logger.error(
          'Ο κύκλος poll απέτυχε — το watermark δεν προχώρησε.',
          error instanceof Error ? error.stack : String(error),
        );
      } finally {
        this.metrics.recordPollCycle(Date.now() - startedAt);
        this.lockToken = null;
        await this.watermarks.releaseLock(token);
      }
    } finally {
      this.isRunning = false;
    }
  }

  private get lockTtlMs(): number {
    return this.config.pollIntervalSeconds * LOCK_TTL_INTERVALS * 1000;
  }

  /**
   * Client-side paging πάνω στο `messages/view` (D8): το Zoho δεν δέχεται
   * φίλτρο `receivedTime >`, οπότε διαβάζουμε φθίνουσα και σταματάμε μόνοι
   * μας στο κατώφλι.
   */
  private async runCycle(): Promise<void> {
    const watermark = await this.watermarks.getWatermark();

    // Το overlap το εφαρμόζει ο caller — το `WatermarkStore` (T12) επιστρέφει
    // ωμή τιμή. Χωρίς αυτό, μηνύματα που έφτασαν στο Zoho με μικρή
    // καθυστέρηση (clock skew, αργό indexing) θα έπεφταν στο κενό.
    const threshold =
      watermark === null
        ? null
        : new Date(
            watermark.getTime() - this.config.pollOverlapMinutes * MINUTE_MS,
          );

    const pageSize = this.config.pollPageSize;
    const maxPages = this.config.pollMaxPages;

    let start = 1;
    let pages = 0;
    let seen = 0;
    let enqueued = 0;
    let reachedWatermark = false;
    let maxReceivedTime: Date | null = null;
    let lastPageWasFull = false;

    for (;;) {
      const page = await this.mail.listMessages({
        folderId: this.config.zohoMailInboxFolderId,
        start,
        limit: pageSize,
      });

      // Μόνο η κενή σελίδα τερματίζει το paging. Δεν σταματάμε σε «κοντή»
      // σελίδα: το `limit` είναι page size, όχι εγγύηση πληρότητας (D8), και
      // μια λάθος υπόθεση εδώ σημαίνει σιωπηλά χαμένα μηνύματα. Το κόστος
      // είναι μία επιπλέον κλήση ανά πλήρη σάρωση.
      if (page.length === 0) {
        break;
      }

      pages += 1;
      lastPageWasFull = page.length === pageSize;

      for (const message of page) {
        seen += 1;

        // Το μέγιστο μαζεύεται από **όλα** τα μηνύματα που είδαμε, όχι μόνο
        // από όσα πιάσαμε: ένα ήδη πιασμένο μήνυμα στην κορυφή θα κρατούσε
        // αλλιώς το watermark πίσω για πάντα.
        if (
          maxReceivedTime === null ||
          message.receivedTime > maxReceivedTime
        ) {
          maxReceivedTime = message.receivedTime;
        }

        if (threshold !== null && message.receivedTime < threshold) {
          reachedWatermark = true;
          break;
        }

        if (await this.claimAndEnqueue(message)) {
          enqueued += 1;
        }
      }

      // Cold start (`threshold === null`): **μόνο** η πρώτη σελίδα. Σκόπιμο —
      // αλλιώς το πρώτο boot θα σάρωνε ολόκληρο το ιστορικό του φακέλου και θα
      // άνοιγε εκατοντάδες tickets. Συνέπεια: τα παλιά emails δεν
      // επεξεργάζονται ποτέ αυτόματα.
      if (reachedWatermark || threshold === null || pages >= maxPages) {
        break;
      }

      start += pageSize;
    }

    // Προειδοποιούμε μόνο αν όντως **έμεινε** δουλειά πίσω: όριο σελίδων που
    // συνέπεσε με το τέλος του φακέλου (κοντή τελευταία σελίδα) δεν είναι
    // backlog, και ένα warn που ουρλιάζει χωρίς λόγο παύει να διαβάζεται.
    if (
      !reachedWatermark &&
      threshold !== null &&
      pages >= maxPages &&
      lastPageWasFull
    ) {
      this.logger.warn(
        `Ο poller έφτασε το όριο των ${maxPages} σελίδων χωρίς να πιάσει το watermark ` +
          `(${seen} μηνύματα σε αυτόν τον κύκλο) — backlog μεγαλύτερος του ορίου.`,
      );
    }

    await this.advanceWatermark(watermark, maxReceivedTime);

    this.logger.log(
      `Κύκλος poll: ${pages} σελίδες, ${seen} μηνύματα, ${enqueued} νέα στην ουρά.`,
    );
  }

  /**
   * Προχωρά το watermark **μόνο** μπροστά. Ένα μικρότερο μέγιστο (π.χ. ο
   * φάκελος άδειασε με μαζική μετακίνηση) δεν πρέπει να ρίξει το watermark
   * πίσω — θα ξανασάρωνε ήδη επεξεργασμένο υλικό χωρίς όφελος.
   */
  private async advanceWatermark(
    previous: Date | null,
    maxReceivedTime: Date | null,
  ): Promise<void> {
    if (maxReceivedTime === null) {
      return;
    }

    if (previous !== null && maxReceivedTime <= previous) {
      return;
    }

    await this.watermarks.setWatermark(maxReceivedTime);
  }

  /**
   * Claim **πριν** το enqueue (D9). Αν το process πέσει ανάμεσα στα δύο, το
   * μήνυμα μένει `CLAIMED` και το μαζεύει ο reaper (T14) — η αντίστροφη σειρά
   * θα επέτρεπε διπλό ticket.
   *
   * `false` = το έχει ήδη πιάσει κάποιος· σιωπηλό skip, όχι log γραμμή ανά
   * μήνυμα (με overlap 10' αυτό είναι η συνήθης περίπτωση).
   */
  private async claimAndEnqueue(message: MailMessageSummary): Promise<boolean> {
    // Χωρίς `zohoThreadId`: το Zoho δεν το δίνει στο `messages/view`. Το
    // συμπληρώνει το `fetch-content` stage από τα RFC 5322 headers, πριν
    // τρέξει ο rule engine που το χρειάζεται (rule #3).
    const claimed = await this.processedMessages.claim({
      zohoMessageId: message.messageId,
      folderId: message.folderId,
      fromAddress: message.fromAddress,
      subject: message.subject,
      receivedTime: message.receivedTime,
      shadowMode: this.config.shadowMode,
    });

    if (!claimed) {
      return false;
    }

    // Δεύτερο επίπεδο dedup πάνω από το claim — ένα job ανά μήνυμα.
    //
    // Το prefix **δεν** είναι διακοσμητικό: τα messageId του Zoho είναι
    // 19ψήφιοι αριθμοί και το BullMQ απορρίπτει αριθμητικό jobId (`Custom Id
    // cannot be integers`). Ο έλεγχός του είναι `${parseInt(id,10)} === id`,
    // οπότε γλιτώνουν μόνο όσα ids χάνουν ακρίβεια πάνω από το
    // MAX_SAFE_INTEGER — δηλαδή περίπου ένα στα δύο. Παύλα και όχι `:`: το
    // BullMQ κρατά το `:` για repeatable jobs και δέχεται μόνο τρία μέρη.
    await this.queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId: message.messageId },
      { jobId: `${TRIAGE_JOB_ID_PREFIX}${message.messageId}` },
    );

    return true;
  }
}
