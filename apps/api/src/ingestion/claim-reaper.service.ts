import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Queue } from 'bullmq';

import { SettingsService } from '../config/settings.service';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import {
  TRIAGE_QUEUE,
  TRIAGE_QUEUE_NAME,
  TriageJobData,
} from '../queue/queue.constants';
import { TRIAGE_JOB_ID_PREFIX } from './poller.service';

/**
 * Μέγιστος αριθμός φορών που ο reaper ξανα-βάζει στην ουρά ένα CLAIMED
 * μήνυμα πριν το χαρακτηρίσει οριστικά FAILED.
 *
 * Η τιμή έρχεται από το `claimReaperMaxAttempts` του `SettingsService`
 * (default 5) — τα thresholds είναι ρυθμίσεις, όχι constants, ώστε να
 * αλλάζουν χωρίς redeploy (D17).
 */

/**
 * Πλήθος εγγραφών ανά cron run. Αποτρέπει unbounded query αν συσσωρευτούν
 * πολλά stale μηνύματα ταυτόχρονα.
 */
const REAP_BATCH_LIMIT = 100;

/**
 * Κλείνει το κενό του claim-before-work (D9): αν το process πέσει ανάμεσα
 * σε `claim()` και `queue.add()`, το μήνυμα μένει `CLAIMED` για πάντα και
 * χάνεται σιωπηλά. Ο reaper τρέχει πιο αραιά από τον poller και ξανα-βάζει
 * στην ουρά ό,τι έχει μείνει `CLAIMED` πέρα από το κατώφλι — **μόνο** αν δεν
 * υπάρχει ήδη job να το δουλεύει (D36).
 *
 * Το κατώφλι `claimReaperStaleMinutes` μετρά wall-clock, όχι αν κάποιος
 * δουλεύει το μήνυμα — τα δύο συμπίπτουν μόνο όσο ρολόι και process τρέχουν
 * μαζί (π.χ. σε process suspend δεν συμπίπτουν). Γι' αυτό πριν από κάθε
 * `incrementAttempts` ο reaper ρωτά το BullMQ (`isJobLive`) αν υπάρχει job σε
 * `active`/`waiting`/`delayed` για το ίδιο `zohoMessageId`· αν ναι, το μήνυμα
 * αργεί αλλά δεν είναι εγκαταλελειμμένο και προσπερνιέται αμετάβλητο. Το
 * stalled detection του BullMQ μένει η δικλείδα από κάτω — δεν αντικαθίσταται.
 *
 * Το `jobId: zohoMessageId` στο ξανα-enqueue σημαίνει ότι αν το job
 * υπάρχει ήδη στην ουρά (π.χ. απλά καθυστερεί), το BullMQ το απορρίπτει
 * σιωπηλά μέσω dedup — αποδεκτό και επιθυμητό, όχι bug.
 */
@Injectable()
export class ClaimReaperService {
  private readonly logger = new Logger(ClaimReaperService.name);

  constructor(
    private readonly processedMessages: ProcessedMessageRepository,
    @Inject(TRIAGE_QUEUE) private readonly queue: Queue<TriageJobData>,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Πιο αραιά από τον poller (π.χ. κάθε 5') ώστε να μην τον ανταγωνίζεται.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleCron(): Promise<void> {
    await this.reapStaleClaims();
  }

  /** Public entrypoint — testable χωρίς να περιμένεις το cron scheduler. */
  async reapStaleClaims(): Promise<void> {
    // Ένα snapshot ανά κύκλο: και τα δύο κατώφλια πρέπει να προέρχονται από
    // την ίδια έκδοση ρυθμίσεων, αλλιώς ένας κύκλος θα μπορούσε να μαζέψει
    // με το παλιό όριο και να χαρακτηρίσει FAILED με το νέο.
    const settings = await this.settings.snapshot();
    const staleThreshold = new Date(
      Date.now() - settings.claimReaperStaleMinutes * 60_000,
    );

    const staleMessages = await this.processedMessages.findStale(
      'CLAIMED',
      staleThreshold,
      REAP_BATCH_LIMIT,
    );

    let reEnqueuedCount = 0;
    let skippedLiveCount = 0;

    for (const message of staleMessages) {
      // Το σήμα ζωής είναι η ουρά, όχι το ρολόι (D36): πριν αγγίξουμε
      // attempts, ρωτάμε αν κάποιος worker δουλεύει αυτό το μήνυμα *τώρα*.
      // Αναστρέψιμος έλεγχος πρώτα, μη αναστρέψιμο incrementAttempts μετά —
      // ποτέ αντίστροφα.
      let isLive: boolean;
      try {
        isLive = await this.isJobLive(message.zohoMessageId);
      } catch (error) {
        // Το Redis δεν απαντά: δεν μπορούμε να αποφασίσει αν το claim είναι
        // εγκαταλελειμμένο ή απλώς αργεί. Δεν θερίζουμε στα τυφλά — ένα
        // claim ορφανό θα είναι εξίσου ορφανό στον επόμενο κύκλο, ενώ ένα
        // attempts++ πάνω σε άγνωστη κατάσταση δεν παίρνεται πίσω.
        this.logger.error(
          `Claim reaper: απέτυχε η ερώτηση στην ουρά για ${message.zohoMessageId} — προσπερνάω τον κύκλο.`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      if (isLive) {
        this.logger.debug(
          `Claim reaper: ${message.zohoMessageId} έχει ενεργό job στην ουρά — προσπερνάω, δεν είναι εγκαταλελειμμένο.`,
        );
        skippedLiveCount += 1;
        continue;
      }

      try {
        const reEnqueued = await this.reapOne(
          message.zohoMessageId,
          settings.claimReaperMaxAttempts,
        );
        if (reEnqueued) {
          reEnqueuedCount += 1;
        }
      } catch (error) {
        // Ένα μήνυμα που σκάει δεν πρέπει να μπλοκάρει τα υπόλοιπα.
        this.logger.error(
          `Claim reaper: αποτυχία επεξεργασίας ${message.zohoMessageId}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    this.logger.log(
      `Claim reaper: βρέθηκαν ${staleMessages.length} stale CLAIMED εγγραφές — ` +
        `ξανα-μπήκαν ${reEnqueuedCount}, προσπεράστηκαν ως ζωντανά ${skippedLiveCount}.`,
    );
  }

  /**
   * Ρωτά το BullMQ αν υπάρχει job για αυτό το μήνυμα σε κατάσταση που
   * σημαίνει «κάποιος το δουλεύει ή θα το δουλέψει σύντομα» (D36). Το
   * `jobId` είναι το ίδιο σχήμα με τον poller και το `reapOne` — αλλιώς θα
   * ρωτούσαμε για λάθος κλειδί.
   */
  private async isJobLive(zohoMessageId: string): Promise<boolean> {
    const jobId = `${TRIAGE_JOB_ID_PREFIX}${zohoMessageId}`;
    const state = await this.queue.getJobState(jobId);
    return state === 'active' || state === 'waiting' || state === 'delayed';
  }

  /**
   * Επεξεργάζεται μία εγγραφή. Επιστρέφει `true` αν ξανα-μπήκε στην ουρά,
   * `false` αν χαρακτηρίστηκε `FAILED`.
   */
  private async reapOne(
    zohoMessageId: string,
    maxAttempts: number,
  ): Promise<boolean> {
    // Χρησιμοποιούμε την επιστρεφόμενη τιμή του incrementAttempts —
    // ξαναδιάβασμα από τη βάση θα εισήγαγε race condition.
    const attempts =
      await this.processedMessages.incrementAttempts(zohoMessageId);

    if (attempts > maxAttempts) {
      await this.processedMessages.markStatus(zohoMessageId, {
        status: 'FAILED',
        lastError: `claim-reaper: υπέρβαση ορίου προσπαθειών (${attempts} > ${maxAttempts})`,
      });
      this.logger.error(
        `ALERT: μήνυμα ${zohoMessageId} έγινε FAILED από τον claim reaper μετά από ${attempts} προσπάθειες.`,
      );
      return false;
    }

    // Ίδιο prefix με τον poller: το BullMQ απορρίπτει αριθμητικό jobId, και
    // διαφορετικό σχήμα εδώ θα έσπαγε το dedup — ο reaper θα έφτιαχνε δεύτερο
    // job για μήνυμα που ήδη τρέχει.
    await this.queue.add(
      TRIAGE_QUEUE_NAME,
      { zohoMessageId },
      { jobId: `${TRIAGE_JOB_ID_PREFIX}${zohoMessageId}` },
    );

    return true;
  }
}
