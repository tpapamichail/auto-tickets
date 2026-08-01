import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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

/**
 * Τα **μόνα** πεδία του μηνύματος που συνοδεύουν μια γραμμή αποτελέσματος:
 * whitelist, όχι αφαίρεση — ένα νέο πεδίο στα `processed_messages` δεν μπορεί
 * να μπει κρυφά στη λίστα του πειράματος (ίδιος κανόνας με το read-model του
 * D23).
 */
export interface ReplayResultMessageFields {
  subject: string;
  fromAddress: string;
  receivedTime?: Date;
}

/**
 * Μία γραμμή της λίστας: το αποθηκευμένο αποτέλεσμα, το `_id` του (ο καλών το
 * χρειάζεται για το `id` του wire) και το μήνυμα στο οποίο αναφέρεται —
 * `null` όταν δεν υπάρχει πια στο read-model.
 */
export type ReplayResultWithMessage = ReplayResult & {
  _id: Types.ObjectId;
  message: ReplayResultMessageFields | null;
};

export interface ReplayResultListPage {
  items: ReplayResultWithMessage[];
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
   *
   * Το `$lookup` προς τα `processed_messages` είναι **μόνο ανάγνωση** (D34: το
   * replay δεν αγγίζει την παραγωγή) και τρέχει **μετά** το `$limit`: το join
   * αφορά τη σελίδα, όχι ολόκληρο το run. Το join ζει εδώ και όχι στον
   * controller για τον προφανή λόγο — αλλιώς θα ήταν μία ανάγνωση ανά γραμμή.
   */
  async list(filter: ReplayResultListFilter): Promise<ReplayResultListPage> {
    const query: Record<string, unknown> = { runId: filter.runId };
    if (filter.changed !== undefined) {
      query.changed = filter.changed;
    }

    const skip = (filter.page - 1) * filter.pageSize;

    const [items, total] = await Promise.all([
      this.model
        .aggregate<ReplayResultWithMessage>([
          { $match: query },
          { $sort: { createdAt: 1 } },
          { $skip: skip },
          { $limit: filter.pageSize },
          {
            $lookup: {
              // Το όνομα της collection του `ProcessedMessage` — δες
              // `processed-message.schema.ts`.
              from: 'processed_messages',
              let: { messageId: '$zohoMessageId' },
              pipeline: [
                {
                  $match: { $expr: { $eq: ['$zohoMessageId', '$$messageId'] } },
                },
                { $limit: 1 },
                // Whitelist μέσα στο ίδιο το join: ό,τι δεν είναι εδώ δεν
                // φτάνει ποτέ στη μνήμη, πόσο μάλλον στο wire.
                {
                  $project: {
                    _id: 0,
                    subject: 1,
                    fromAddress: 1,
                    receivedTime: 1,
                  },
                },
              ],
              as: 'message',
            },
          },
          // `null`, όχι απόν πεδίο: «δεν βρέθηκε» πρέπει να διαβάζεται ρητά.
          {
            $addFields: {
              message: { $ifNull: [{ $arrayElemAt: ['$message', 0] }, null] },
            },
          },
        ])
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);

    return { items, total };
  }
}
