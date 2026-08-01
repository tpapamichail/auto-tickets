import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';

/**
 * «Πόση ώρα χωρίς πρόοδο σημαίνει νεκρό run» για ένα `RUNNING` run (D35).
 *
 * Ο υπολογισμός γίνεται πάνω στο χειρότερο ρεαλιστικό διάστημα **χωρίς
 * πρόοδο** — δηλαδή ένα μήνυμα, όχι ολόκληρο το run: η πρόοδος μετριέται ανά
 * μήνυμα (`incrementCounters`, που σπρώχνει το `updatedAt`).
 *
 *   Ένα μήνυμα = μία κλήση `OpenRouterClient.complete` (ο
 *   `ReplayExecutorService` κάνει ακριβώς μία ανά μήνυμα), και ο client τρέχει
 *   με `maxRetries: 0` στο SDK και **ένα** δικό του retry layer:
 *
 *     OPENROUTER_TIMEOUT_MS (30.000 default) × (1 + OPENROUTER_MAX_RETRIES = 2)
 *       = 3 προσπάθειες × 30s = 90s
 *     + backoff 200ms + 400ms                ≈ 91s
 *
 * 15 λεπτά είναι ~10× αυτό. Το περιθώριο δεν είναι διακοσμητικό: καλύπτει
 * ακόμη και `OPENROUTER_TIMEOUT_MS` τριπλάσιο του default (3 × 90s = 4,5') με
 * χώρο από πάνω, ώστε ένα ζωντανό αλλά αργό run να μη θερίζεται ποτέ κατά
 * λάθος — το false positive είναι το τίμημα που το D35 ονομάζει ρητά.
 *
 * **Σταθερά, όχι ρύθμιση** (D35, ίδιο σκεπτικό με το `REPLAY_MAX_MESSAGES`):
 * κανείς δεν έχει λόγο να την αλλάξει από φόρμα, και κάθε ρύθμιση είναι
 * επιφάνεια που πρέπει να επικυρωθεί.
 */
export const REPLAY_RUNNING_STALE_MS = 15 * 60_000;

/**
 * Το κατώφλι του `PENDING` (D35) — **μικρότερο**, γιατί ένα `PENDING` run δεν
 * κάνει καμία δουλειά που θα μπορούσε να αργήσει: το `409` του T89 εγγυάται
 * ότι δεν υπάρχει δεύτερο run μπροστά του, και ο worker (δική του ουρά,
 * concurrency 1) το πιάνει σε δευτερόλεπτα. Το μόνο νόμιμο διάστημα αναμονής
 * είναι ένα restart/deploy του api ανάμεσα στο `queue.add` και στο pickup·
 * 10 λεπτά καλύπτουν άνετα ακόμη και αργό rollout, και μετά από αυτά το job
 * δεν αργεί — **λείπει** (flush του Redis, καθαρισμένη ουρά, χαμένο
 * connection).
 */
export const REPLAY_PENDING_STALE_MS = 10 * 60_000;

/**
 * Πλήθος runs ανά κύκλο. Το συμβόλαιο λέει «ένα πείραμα τη φορά», άρα
 * κανονικά ο reaper βρίσκει το πολύ ένα — το όριο υπάρχει για να μη γίνει
 * unbounded query αν κάτι πάει στραβά, ίδιο σκεπτικό με τον claim reaper (D9).
 */
const REAP_BATCH_LIMIT = 20;

type ReapableStatus = 'PENDING' | 'RUNNING';

/**
 * Ο reaper των κολλημένων replay runs (D35, T92).
 *
 * **Τι λύνει:** επειδή το `POST /admin/replay` απαντά `409` όσο υπάρχει run σε
 * `PENDING`/`RUNNING` (T89), ένα run που κόπηκε σε σκληρό τερματισμό δεν χάνει
 * μόνο τον εαυτό του — παγώνει **κάθε επόμενο πείραμα**, μέχρι κάποιος ανοίξει
 * `mongosh`. Ο reaper κλείνει την προθεσμία μόνος του.
 *
 * **Τι δεν είναι:** ούτε cancel (κανείς δεν το ζήτησε) ούτε resume (τίποτα δεν
 * συνεχίζεται) — το D34 τα κρατά ρητά εκτός και μένουν εκτός. Είναι λήξη
 * προθεσμίας: ένα run χωρίς πρόοδο θεωρείται νεκρό και κλείνει σε `FAILED` με
 * ρητή αιτία στο `error`, που η σελίδα του run (T90) δείχνει ήδη πλήρες. Καμία
 * αλλαγή στο wire contract, κανένα νέο πεδίο στο schema.
 *
 * **Γιατί δεν χρειάζεται lock:** η μετάβαση είναι conditional update πάνω στο
 * `status` *και* στην προθεσμία (`failStale`) — δεν μπορεί να πατήσει πάνω σε
 * ζωντανή μετάβαση του processor, ούτε σε run που ξύπνησε στο ενδιάμεσο.
 *
 * Ξεχωριστός από τον `ClaimReaperService` του ingestion (D9) και όχι επέκτασή
 * του: άλλο domain, άλλη collection, άλλο κατώφλι — και εκείνου τα κατώφλια
 * είναι ρυθμίσεις (D17), εδώ σταθερές (D35).
 */
@Injectable()
export class ReplayReaperService {
  private readonly logger = new Logger(ReplayReaperService.name);

  constructor(private readonly runs: ReplayRunRepository) {}

  /**
   * Ίδια συχνότητα με τον claim reaper: το κατώφλι είναι λεπτά, όχι
   * δευτερόλεπτα, άρα ένα πέρασμα ανά πέντε λεπτά προσθέτει το πολύ πέντε
   * λεπτά καθυστέρηση σε μια προθεσμία δεκαπέντε.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleCron(): Promise<void> {
    await this.reapStaleRuns();
  }

  /** Public entrypoint — testable χωρίς να περιμένεις τον scheduler. */
  async reapStaleRuns(): Promise<void> {
    await this.reap(
      'RUNNING',
      REPLAY_RUNNING_STALE_MS,
      (minutes) =>
        `replay-reaper: το run έμεινε RUNNING χωρίς πρόοδο για ${minutes} ` +
        `λεπτά (κατώφλι ${minutesOf(REPLAY_RUNNING_STALE_MS)}) — ο worker που ` +
        'το εκτελούσε θεωρείται νεκρός. Δεν υπάρχει συνέχιση: ξεκίνησε νέο ' +
        'πείραμα.',
    );

    await this.reap(
      'PENDING',
      REPLAY_PENDING_STALE_MS,
      (minutes) =>
        `replay-reaper: το run έμεινε PENDING για ${minutes} λεπτά (κατώφλι ` +
        `${minutesOf(REPLAY_PENDING_STALE_MS)}) χωρίς να το πιάσει worker — ` +
        'το job χάθηκε από την ουρά. Ξεκίνησε νέο πείραμα.',
    );
  }

  /**
   * Ένα πέρασμα για μία κατάσταση. Το `olderThan` υπολογίζεται **μία** φορά
   * και ταξιδεύει μέχρι μέσα στο update: το ερώτημα και η μετάβαση πρέπει να
   * κρίνουν με το ίδιο σημείο αποκοπής, αλλιώς ένα run που ξύπνησε στο
   * ενδιάμεσο θα σκοτωνόταν με παλιό κριτήριο.
   */
  private async reap(
    status: ReapableStatus,
    thresholdMs: number,
    reason: (minutes: number) => string,
  ): Promise<void> {
    const olderThan = new Date(Date.now() - thresholdMs);
    const stale = await this.runs.findStale(
      status,
      olderThan,
      REAP_BATCH_LIMIT,
    );

    for (const run of stale) {
      const id = String(run._id);
      const minutes = minutesWithoutProgress(run.updatedAt);

      try {
        const reaped = await this.runs.failStale(
          id,
          status,
          olderThan,
          reason(minutes),
        );

        if (reaped) {
          this.logger.warn(
            `Replay reaper: το run ${id} θερίστηκε — ${minutes} λεπτά σε ` +
              `${status} χωρίς πρόοδο. Έγινε FAILED, το replay lab ξεμπλοκάρει.`,
          );
        }
      } catch (error) {
        // Ένα run που σκάει δεν πρέπει να μπλοκάρει τα υπόλοιπα.
        this.logger.error(
          `Replay reaper: αποτυχία θερισμού του run ${id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }
}

function minutesOf(ms: number): number {
  return Math.round(ms / 60_000);
}

/**
 * Πόσα λεπτά χωρίς πρόοδο, στρογγυλεμένα προς τα κάτω. Το `updatedAt` λείπει
 * μόνο σε document γραμμένο εκτός Mongoose — τότε το «0» λέει την αλήθεια που
 * ξέρουμε (καμία γνωστή πρόοδος), αντί για `NaN` στο μήνυμα του χειριστή.
 */
function minutesWithoutProgress(updatedAt: Date | undefined): number {
  if (updatedAt === undefined) {
    return 0;
  }
  return Math.floor((Date.now() - updatedAt.getTime()) / 60_000);
}
