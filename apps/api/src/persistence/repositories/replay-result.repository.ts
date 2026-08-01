import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type {
  ClassificationResult,
  DecisionKind,
  NeedsReviewReason,
  PersistedDecisionPath,
  ProcessedMessageStatus,
  SkipReason,
} from '@auto-tickets/shared';

import {
  ReplayResult,
  ReplayResultDocument,
} from '../schemas/replay-result.schema';

export interface InsertReplayOldDecision {
  classification: ClassificationResult | null;
  status: ProcessedMessageStatus;
  decisionPath: PersistedDecisionPath;
}

export interface InsertReplayDecideOutcome {
  kind: DecisionKind;
  reason?: NeedsReviewReason | SkipReason;
}

export interface InsertReplayNewDecision {
  classification: ClassificationResult;
  outcome: InsertReplayDecideOutcome;
}

export interface InsertReplayUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface InsertReplayResultInput {
  runId: string;
  auditId: string;
  zohoMessageId: string;
  oldDecision: InsertReplayOldDecision;
  /** `null` όταν το μήνυμα απέτυχε στο πείραμα — δες `error`. */
  newDecision: InsertReplayNewDecision | null;
  changed: boolean;
  changedFields: string[];
  /** `null` όταν δεν έγινε ποτέ κλήση (π.χ. breaker ανοιχτός). */
  usage: InsertReplayUsage | null;
  /** Κωδικός, όχι ελεύθερο κείμενο — π.χ. `SCHEMA_MISMATCH`. */
  error?: string;
}

export interface ReplayResultListFilter {
  runId: string;
  /** `undefined` = χωρίς φίλτρο (όλα). */
  changed?: boolean;
  page: number;
  pageSize: number;
}

export interface ReplayResultListPage {
  items: ReplayResult[];
  total: number;
}

/**
 * Λεπτές μέθοδοι πάνω από Mongoose, χωρίς business logic (T86). Το
 * append-only χαρακτήρα το εγγυάται το strict schema (D34, «όχι τρίτο
 * αντίγραφο prompt»), όχι μια απουσία μεθόδου εδώ.
 */
@Injectable()
export class ReplayResultRepository {
  constructor(
    @InjectModel(ReplayResult.name)
    private readonly model: Model<ReplayResultDocument>,
  ) {}

  async insert(input: InsertReplayResultInput): Promise<ReplayResultDocument> {
    return this.model.create(input);
  }

  /**
   * Η κύρια ανάγνωση: «τα diffs ενός run», σελιδοποιημένα, με φίλτρο
   * `changed` (D34/T89: `GET /admin/replay/:id/results?changed=...`).
   */
  async list(filter: ReplayResultListFilter): Promise<ReplayResultListPage> {
    const query: Record<string, unknown> = { runId: filter.runId };
    if (filter.changed !== undefined) {
      query.changed = filter.changed;
    }

    const skip = (filter.page - 1) * filter.pageSize;

    const [items, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(filter.pageSize)
        .lean<ReplayResult[]>()
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);

    return { items, total };
  }
}
