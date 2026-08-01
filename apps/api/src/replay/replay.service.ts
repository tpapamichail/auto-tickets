import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import type {
  DecisionPath,
  ProcessedMessageStatus,
  ReplayCandidateConfig,
  ReplayPreviewResponse,
  ReplayRunCounters,
} from '@auto-tickets/shared';

import { PROMPT_VERSION } from '../classification/llm/prompt';
import { SettingsService } from '../config/settings.service';
import { requireSetting } from '../config/settings.types';
import type { SettingsSnapshot } from '../config/settings.types';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import type { ReplayCorpus } from '../persistence/repositories/classification-audit.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { CreateReplayRunCandidateConfig } from '../persistence/repositories/replay-run.repository';
import type { ReplayRun } from '../persistence/schemas/replay-run.schema';
import {
  REPLAY_QUEUE,
  REPLAY_QUEUE_NAME,
  ReplayJobData,
  replayJobId,
} from '../queue/queue.constants';

/**
 * **Σταθερά, όχι ρύθμιση** (D34, ίδιο σκεπτικό με τα κατώφλια του D25): ένα
 * όριο κόστους που χαλαρώνει από τη φόρμα δεν είναι όριο. Είναι και η
 * προεπιλογή όταν ο χειριστής δεν δίνει `limit`.
 */
export const REPLAY_MAX_MESSAGES = 500;

/** Τα φίλτρα corpus όπως τα δίνει ο καλών — `limit` προαιρετικό. */
export interface ReplayRequestFilters {
  from?: Date;
  to?: Date;
  status?: ProcessedMessageStatus;
  decisionPath?: DecisionPath;
  limit?: number;
}

/** Το run όπως γράφτηκε, μαζί με την ταυτότητά του. */
export interface CreatedReplayRun {
  id: string;
  run: ReplayRun;
}

/**
 * Δεν υπάρχει τίποτα αναπαράξιμο στα φίλτρα (D34). Ένα run με μηδέν επιλέξιμα
 * θα ολοκληρωνόταν αμέσως ως «επιτυχία» χωρίς να έχει ελέγξει τίποτα — που
 * είναι ακριβώς το ψέμα που το D34 απαγορεύει.
 */
export class ReplayEmptyCorpusError extends Error {
  constructor(readonly corpus: { matched: number; ineligible: number }) {
    super(
      'Κανένα αναπαράξιμο μήνυμα στα φίλτρα: ' +
        `${corpus.matched} ταίριαξαν, ${corpus.ineligible} χωρίς αποθηκευμένο prompt.`,
    );
    this.name = 'ReplayEmptyCorpusError';
  }
}

/** Ένα πείραμα τη φορά (D34) — ο καλών το μεταφράζει σε `409` (T89). */
export class ReplayRunActiveError extends Error {
  constructor(readonly activeRunId: string) {
    super(
      `Υπάρχει ήδη ενεργό πείραμα (${activeRunId}). Ένα run τη φορά — ` +
        'περίμενε να ολοκληρωθεί.',
    );
    this.name = 'ReplayRunActiveError';
  }
}

/**
 * Το replay lab από τη μεριά του χειριστή (D34, T87): τι θα κοστίσει, και —
 * αν το εγκρίνει — ένα run στην ουρά `replay`.
 */
@Injectable()
export class ReplayService {
  private readonly logger = new Logger(ReplayService.name);

  constructor(
    private readonly audits: ClassificationAuditRepository,
    private readonly runs: ReplayRunRepository,
    private readonly settings: SettingsService,
    @Inject(REPLAY_QUEUE) private readonly queue: Queue<ReplayJobData>,
  ) {}

  /**
   * «Τι θα κοστίσει;» (D34, «το κόστος είναι ορατό πριν ξεκινήσει»).
   *
   * **Καμία εγγραφή, καμία κλήση στο μοντέλο.** Το `tokenEstimate` είναι
   * άθροισμα του usage των **αρχικών** κλήσεων: πραγματικοί αριθμοί, αλλά για
   * άλλο μοντέλο και άλλον tokenizer — τάξη μεγέθους, όχι λογαριασμός. Γι'
   * αυτό λέγεται `tokenEstimate` και όχι `tokens`.
   */
  async preview(
    filters: ReplayRequestFilters,
    overrides: ReplayCandidateConfig,
  ): Promise<ReplayPreviewResponse> {
    // Το `overrides` δεν αλλάζει το corpus — μπαίνει στην υπογραφή γιατί η
    // προεπισκόπηση αφορά **αυτό** το πείραμα, και μια μελλοντική εκτίμηση
    // κόστους ανά μοντέλο (τιμοκατάλογος του OpenRouter) θα το χρειαστεί.
    void overrides;

    const corpus = await this.audits.selectReplayCorpus(
      this.corpusFilter(filters),
    );

    return {
      ...this.countersOf(corpus),
      tokenEstimate: {
        inputTokens: sum(corpus.entries.map((entry) => entry.inputTokens)),
        outputTokens: sum(corpus.entries.map((entry) => entry.outputTokens)),
      },
    };
  }

  /**
   * Δημιουργεί το run και το βάζει στην ουρά — τίποτα δεν εκτελείται εδώ.
   *
   * Η σειρά είναι σκόπιμη: **πρώτα** ο έλεγχος «τρέχει ήδη κάτι;», μετά το
   * corpus, μετά η εγγραφή, μετά οι μετρητές, και **τελευταίο** το
   * `queue.add`. Ένα job που έμπαινε πριν γραφτούν οι μετρητές θα μπορούσε να
   * καταναλωθεί από τον worker πάνω σε run με μηδενικούς μετρητές, και το
   * progress του θα ξεκινούσε από ψέμα.
   */
  async create(
    filters: ReplayRequestFilters,
    overrides: ReplayCandidateConfig,
  ): Promise<CreatedReplayRun> {
    const active = await this.runs.findActive();
    if (active !== null) {
      throw new ReplayRunActiveError(String(active._id));
    }

    const corpusFilter = this.corpusFilter(filters);
    const corpus = await this.audits.selectReplayCorpus(corpusFilter);
    const counters = this.countersOf(corpus);

    if (counters.eligible === 0) {
      throw new ReplayEmptyCorpusError(corpus);
    }

    const settings = await this.settings.snapshot();
    const candidateConfig = resolveCandidateConfig(settings, overrides);

    const created = await this.runs.create({
      filters: corpusFilter,
      candidateConfig,
      // Της **παραγωγής**, όχι του candidate: τι ίσχυε τη στιγμή του run, ώστε
      // μια ανάγνωση μηνών μετά να ξέρει τι συγκρίνει (D34, «το τίμημα»).
      promptVersion: PROMPT_VERSION,
      settingsVersion: settings.version,
    });
    const id = String(created._id);

    await this.runs.incrementCounters(id, counters);
    await this.queue.add(
      REPLAY_QUEUE_NAME,
      { runId: id },
      { jobId: replayJobId(id) },
    );

    this.logger.log(
      `replay run ${id} → PENDING (matched=${counters.matched} ` +
        `eligible=${counters.eligible} ineligible=${counters.ineligible} ` +
        `model=${candidateConfig.model} limit=${corpusFilter.limit})`,
    );

    const run = await this.runs.findById(id);
    if (run === null) {
      throw new Error(
        `Το run ${id} δεν βρέθηκε αμέσως μετά τη δημιουργία του.`,
      );
    }

    return { id, run };
  }

  /**
   * Τα φίλτρα όπως φτάνουν στη Mongo — και όπως γράφονται στο run.
   *
   * Το `limit` **ψαλιδίζεται**, δεν απορρίπτεται (D34): ένα αίτημα για 5.000
   * μηνύματα είναι κατανοητή επιθυμία, όχι σφάλμα. Η σημείωση που το κάνει
   * ορατό είναι ότι το run κρατά το **πραγματικό** όριο: όποιος διαβάσει το
   * πείραμα βλέπει `limit: 500` και ξέρει ακριβώς τι έτρεξε — ένα run δεν
   * υπόσχεται ποτέ περισσότερα από όσα έκανε.
   */
  private corpusFilter(filters: ReplayRequestFilters): {
    from?: Date;
    to?: Date;
    status?: ProcessedMessageStatus;
    decisionPath?: DecisionPath;
    limit: number;
  } {
    const requested = filters.limit;
    const limit =
      requested === undefined || requested > REPLAY_MAX_MESSAGES
        ? REPLAY_MAX_MESSAGES
        : requested;

    if (requested !== undefined && requested > REPLAY_MAX_MESSAGES) {
      this.logger.warn(
        `Το ζητούμενο limit ${requested} ξεπερνά το όριο του replay ` +
          `(${REPLAY_MAX_MESSAGES}) και ψαλιδίστηκε — το run καταγράφει το ` +
          'πραγματικό όριο.',
      );
    }

    return {
      ...(filters.from !== undefined ? { from: filters.from } : {}),
      ...(filters.to !== undefined ? { to: filters.to } : {}),
      ...(filters.status !== undefined ? { status: filters.status } : {}),
      ...(filters.decisionPath !== undefined
        ? { decisionPath: filters.decisionPath }
        : {}),
      limit,
    };
  }

  /** `matched === eligible + ineligible` — δες `selectReplayCorpus`. */
  private countersOf(
    corpus: ReplayCorpus,
  ): Pick<ReplayRunCounters, 'matched' | 'eligible' | 'ineligible'> {
    return {
      matched: corpus.matched,
      eligible: corpus.entries.length,
      ineligible: corpus.ineligible,
    };
  }
}

/**
 * Τρέχον snapshot (D17) **συγχωνευμένο per-key** με τα overrides — ίδια
 * σημασιολογία με το `PUT /admin/settings` (D19): ό,τι δεν στάλθηκε κρατά την
 * τρέχουσα τιμή.
 *
 * Ο έλεγχος είναι `!== undefined`, ποτέ truthiness: `0` (θερμοκρασία του D27)
 * και `[]` (κενή λίστα τμημάτων) είναι έγκυρες, σκόπιμες τιμές του πειράματος
 * — ένας έλεγχος αληθοφάνειας θα τις έριχνε σιωπηλά πίσω στην τρέχουσα ρύθμιση
 * και το run θα δοκίμαζε κάτι άλλο από αυτό που ζητήθηκε.
 *
 * Οι λίστες **αντιγράφονται**: το snapshot είναι frozen (`SettingsService`),
 * και το run γράφει δικό του αντίτυπο που δεν αλλάζει όταν αλλάξουν οι
 * ρυθμίσεις.
 */
export function resolveCandidateConfig(
  settings: SettingsSnapshot,
  overrides: ReplayCandidateConfig,
): CreateReplayRunCandidateConfig {
  return {
    // Το μοντέλο είναι το μόνο υποχρεωτικό: χωρίς αυτό δεν υπάρχει πείραμα.
    // Ρητό σφάλμα εδώ, όχι κενό `model` που ο πάροχος θα απέρριπτε αργότερα.
    model: overrides.model ?? requireSetting(settings, 'openRouterModel'),
    temperature: overrides.temperature ?? settings.openRouterTemperature,
    llmSupportConfidenceThreshold:
      overrides.llmSupportConfidenceThreshold ??
      settings.llmSupportConfidenceThreshold,
    llmNotSupportConfidenceThreshold:
      overrides.llmNotSupportConfidenceThreshold ??
      settings.llmNotSupportConfidenceThreshold,
    llmDepartmentConfidenceThreshold:
      overrides.llmDepartmentConfidenceThreshold ??
      settings.llmDepartmentConfidenceThreshold,
    llmSkippedRuleConfidenceThreshold:
      overrides.llmSkippedRuleConfidenceThreshold ??
      settings.llmSkippedRuleConfidenceThreshold,
    zohoDeskDepartments: [
      ...(overrides.zohoDeskDepartments ?? settings.zohoDeskDepartments),
    ],
    zohoMailSkippedRules: [
      ...(overrides.zohoMailSkippedRules ?? settings.zohoMailSkippedRules),
    ],
    zohoDeskPriorities: [
      ...(overrides.zohoDeskPriorities ?? settings.zohoDeskPriorities),
    ],
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
