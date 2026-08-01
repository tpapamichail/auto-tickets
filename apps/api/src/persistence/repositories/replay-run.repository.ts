import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type {
  DecisionPath,
  DepartmentMapping,
  PriorityMapping,
  ProcessedMessageStatus,
  SkippedRule,
} from '@auto-tickets/shared';

import { ReplayRun, ReplayRunDocument } from '../schemas/replay-run.schema';

export interface CreateReplayRunFilters {
  from?: Date;
  to?: Date;
  status?: ProcessedMessageStatus;
  decisionPath?: DecisionPath;
  limit: number;
}

/** Το candidate config **όπως επιλύθηκε** (D34) — πλήρες snapshot, όχι μόνο overrides. */
export interface CreateReplayRunCandidateConfig {
  model: string;
  temperature: number;
  llmSupportConfidenceThreshold: number;
  llmNotSupportConfidenceThreshold: number;
  llmDepartmentConfidenceThreshold: number;
  llmSkippedRuleConfidenceThreshold: number;
  zohoDeskDepartments: DepartmentMapping[];
  zohoMailSkippedRules: SkippedRule[];
  zohoDeskPriorities: PriorityMapping[];
}

export interface CreateReplayRunInput {
  filters: CreateReplayRunFilters;
  candidateConfig: CreateReplayRunCandidateConfig;
  promptVersion: string;
  settingsVersion: number;
}

/**
 * Ατομική αύξηση μετρητών (D34) — μόνο τα κλειδιά που δόθηκαν αυξάνονται,
 * τα υπόλοιπα μένουν όπως ήταν.
 */
export interface ReplayRunCounterDelta {
  matched?: number;
  eligible?: number;
  ineligible?: number;
  processed?: number;
  changed?: number;
  failed?: number;
}

/**
 * Ένα run διαβασμένο με `lean()`, **μαζί** με το `_id` του. Η κλάση `ReplayRun`
 * περιγράφει μόνο τα πεδία του σχήματος· όποιος χρειάζεται την ταυτότητα του
 * run (π.χ. για να την επιστρέψει σε `409`) τη χρειάζεται τυπωμένη, όχι με cast.
 */
export type ReplayRunWithId = ReplayRun & { _id: Types.ObjectId };

export interface ReplayRunListPage {
  items: ReplayRunWithId[];
  total: number;
}

/**
 * Λεπτές μέθοδοι πάνω από Mongoose, χωρίς business logic — ίδιο ύφος με το
 * `ClassificationAuditRepository`/`ProcessedMessageRepository` (T86).
 */
@Injectable()
export class ReplayRunRepository {
  constructor(
    @InjectModel(ReplayRun.name)
    private readonly model: Model<ReplayRunDocument>,
  ) {}

  async create(input: CreateReplayRunInput): Promise<ReplayRunDocument> {
    return this.model.create({
      filters: input.filters,
      candidateConfig: input.candidateConfig,
      status: 'PENDING',
      promptVersion: input.promptVersion,
      settingsVersion: input.settingsVersion,
    });
  }

  /**
   * `PENDING → RUNNING`. Το φίλτρο `status: 'PENDING'` μπαίνει μέσα στο ίδιο
   * `updateOne` — όχι read-then-write — ώστε η μετάβαση να είναι ατομική: ένα
   * run δεν τρέχει δύο φορές (D34), ούτε αν δύο workers την ξεκινήσουν
   * ταυτόχρονα.
   */
  async markRunning(id: string): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { _id: id, status: 'PENDING' },
        { $set: { status: 'RUNNING' } },
      )
      .exec();
    return result.matchedCount > 0;
  }

  /** `RUNNING → DONE`. */
  async markDone(id: string): Promise<boolean> {
    const result = await this.model
      .updateOne({ _id: id, status: 'RUNNING' }, { $set: { status: 'DONE' } })
      .exec();
    return result.matchedCount > 0;
  }

  /** `RUNNING → FAILED`, με την αιτία του run (όχι ενός μηνύματος). */
  async markFailed(id: string, error: string): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { _id: id, status: 'RUNNING' },
        { $set: { status: 'FAILED', error } },
      )
      .exec();
    return result.matchedCount > 0;
  }

  /**
   * `$inc` ατομικό ανά κλειδί — πολλά μηνύματα μπορούν να ενημερώνουν τους
   * ίδιους μετρητές ταυτόχρονα χωρίς lost update. Κλειδιά με `0`/`undefined`
   * παραλείπονται: ένα `$inc: { x: 0 }` είναι no-op αλλά περιττό round-trip.
   */
  async incrementCounters(
    id: string,
    delta: ReplayRunCounterDelta,
  ): Promise<void> {
    const inc: Record<string, number> = {};
    for (const [key, value] of Object.entries(delta)) {
      if (typeof value === 'number' && value !== 0) {
        inc[`counters.${key}`] = value;
      }
    }

    if (Object.keys(inc).length === 0) {
      return;
    }

    await this.model.updateOne({ _id: id }, { $inc: inc }).exec();
  }

  /**
   * Το run που «τρέχει τώρα» — `PENDING` ή `RUNNING`, νεότερο πρώτο.
   *
   * **Γιατί υπάρχει** (T87, πέρα από το T86): το concurrency 1 της ουράς
   * σειριοποιεί τα runs αλλά δεν τα εμποδίζει να στοιβαχτούν. Το «ένα πείραμα
   * τη φορά» γίνεται συμβόλαιο του API (T89: `409` με το id του ενεργού run)
   * μόνο αν κάποιος μπορεί να ρωτήσει «τρέχει ήδη κάτι;» — αυτή είναι η
   * ερώτηση. Καθαρή ανάγνωση, καμία μετάβαση.
   *
   * Επιστρέφει και το `_id`: χωρίς αυτό ο καλών δεν έχει τι να βάλει στο
   * μήνυμα του `409`.
   */
  async findActive(): Promise<ReplayRunWithId | null> {
    return this.model
      .findOne({ status: { $in: ['PENDING', 'RUNNING'] } })
      .sort({ createdAt: -1 })
      .lean<ReplayRunWithId>()
      .exec();
  }

  async findById(id: string): Promise<ReplayRun | null> {
    return this.model.findById(id).lean<ReplayRun>().exec();
  }

  /**
   * Η λίστα του `GET /admin/replay` (T89): φθίνουσα κατά `createdAt`, συν το
   * πλήθος. Ίδιο σχήμα σελίδας με το `ProcessedMessageRepository.list`.
   *
   * Τα items έρχονται **με το `_id`** τους — όπως και το `findActive`: χωρίς
   * αυτό ο καλών δεν έχει τι να βάλει στο `id` της κάθε γραμμής, ούτε πού να
   * δείξει ο σύνδεσμος προς τη λεπτομέρεια.
   */
  async list(page: number, pageSize: number): Promise<ReplayRunListPage> {
    const skip = (page - 1) * pageSize;

    const [items, total] = await Promise.all([
      this.model
        .find()
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean<ReplayRunWithId[]>()
        .exec(),
      this.model.countDocuments().exec(),
    ]);

    return { items, total };
  }
}
