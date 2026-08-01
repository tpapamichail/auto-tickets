import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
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

export interface ReplayRunListPage {
  items: ReplayRun[];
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
      .updateOne({ _id: id, status: 'PENDING' }, { $set: { status: 'RUNNING' } })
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

  async findById(id: string): Promise<ReplayRun | null> {
    return this.model.findById(id).lean<ReplayRun>().exec();
  }

  /**
   * Η λίστα του `GET /admin/replay` (T89): φθίνουσα κατά `createdAt`, συν το
   * πλήθος. Ίδιο σχήμα σελίδας με το `ProcessedMessageRepository.list`.
   */
  async list(page: number, pageSize: number): Promise<ReplayRunListPage> {
    const skip = (page - 1) * pageSize;

    const [items, total] = await Promise.all([
      this.model
        .find()
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean<ReplayRun[]>()
        .exec(),
      this.model.countDocuments().exec(),
    ]);

    return { items, total };
  }
}
