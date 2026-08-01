import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import {
  DECISION_KINDS,
  DECISION_PATHS,
  NEEDS_REVIEW_REASONS,
  PROCESSED_MESSAGE_STATUSES,
  SKIP_REASONS,
  type ClassificationResult,
  type DecisionKind,
  type NeedsReviewReason,
  type PersistedDecisionPath,
  type ProcessedMessageStatus,
  type SkipReason,
} from '@auto-tickets/shared';

export type ReplayResultDocument = ReplayResult & Document;

/**
 * Το αποτέλεσμα του pure decide πάνω στα candidate κατώφλια (D34/T88) —
 * κρίση, όχι ενέργεια. Δεν εκτελείται ποτέ act/finalize πάνω σε αυτό.
 */
@Schema({ _id: false })
export class ReplayDecideOutcome {
  @Prop({ type: String, required: true, enum: [...DECISION_KINDS] })
  kind!: DecisionKind;

  @Prop({
    type: String,
    required: false,
    enum: [...NEEDS_REVIEW_REASONS, ...SKIP_REASONS],
  })
  reason?: NeedsReviewReason | SkipReason;
}

export const ReplayDecideOutcomeSchema =
  SchemaFactory.createForClass(ReplayDecideOutcome);

/**
 * Η **παλιά** απόφαση, όπως γράφτηκε τότε: η ταξινόμηση του audit record
 * (`null` όταν εκείνη η κλήση δεν παρήγαγε ποτέ έγκυρη ταξινόμηση) συν το
 * τελικό status/decisionPath που έχει σήμερα το `processed_messages`.
 */
@Schema({ _id: false })
export class ReplayOldDecisionSnapshot {
  @Prop({ type: SchemaTypes.Mixed, required: false, default: null })
  classification!: ClassificationResult | null;

  @Prop({
    type: String,
    required: true,
    enum: [...PROCESSED_MESSAGE_STATUSES],
  })
  status!: ProcessedMessageStatus;

  @Prop({ type: String, enum: [...DECISION_PATHS, null], default: null })
  decisionPath!: PersistedDecisionPath;
}

export const ReplayOldDecisionSnapshotSchema = SchemaFactory.createForClass(
  ReplayOldDecisionSnapshot,
);

/**
 * Η **νέα** κρίση: η ταξινόμηση του candidate μοντέλου συν το αποτέλεσμα του
 * decide. Το `reasoning` της νέας κρίσης **μένει** εδώ — είναι μέρος της
 * απόφασης, όχι του prompt (D34). Ποτέ το `sentPrompt`.
 */
@Schema({ _id: false })
export class ReplayNewDecisionSnapshot {
  @Prop({ type: SchemaTypes.Mixed, required: true })
  classification!: ClassificationResult;

  @Prop({ type: ReplayDecideOutcomeSchema, required: true })
  outcome!: ReplayDecideOutcome;
}

export const ReplayNewDecisionSnapshotSchema = SchemaFactory.createForClass(
  ReplayNewDecisionSnapshot,
);

@Schema({ _id: false })
export class ReplayUsageSnapshot {
  @Prop({ type: Number, required: true })
  inputTokens!: number;

  @Prop({ type: Number, required: true })
  outputTokens!: number;
}

export const ReplayUsageSnapshotSchema =
  SchemaFactory.createForClass(ReplayUsageSnapshot);

/**
 * Μία γραμμή ανά μήνυμα (D34, T86): η σύγκριση τότε/τώρα, χωρίς κανένα
 * κείμενο prompt.
 *
 * **`strict: 'throw'`** αντί για το προεπιλεγμένο σιωπηλό drop της Mongoose:
 * το «όχι τρίτο αντίγραφο λογοκριμένου κειμένου» (D34) είναι ιδιότητα του
 * σχήματος, όχι ευχή — μια προσπάθεια να γραφτεί `sentPrompt` (ή οποιοδήποτε
 * άλλο άγνωστο πεδίο) πρέπει να αποτύχει με θόρυβο, όχι να εξαφανιστεί
 * σιωπηλά αφήνοντας την εντύπωση ότι αποθηκεύτηκε.
 *
 * **Χωρίς TTL** — ίδια πολιτική με το `classification_audit` και το
 * `replay_runs`.
 */
@Schema({
  collection: 'replay_results',
  timestamps: { createdAt: true, updatedAt: false },
  strict: 'throw',
})
export class ReplayResult {
  @Prop({ type: String, required: true })
  runId!: string;

  @Prop({ type: String, required: true })
  auditId!: string;

  @Prop({ type: String, required: true })
  zohoMessageId!: string;

  @Prop({ type: ReplayOldDecisionSnapshotSchema, required: true })
  oldDecision!: ReplayOldDecisionSnapshot;

  /** `null` όταν το μήνυμα απέτυχε στο πείραμα — δες `error`. */
  @Prop({
    type: ReplayNewDecisionSnapshotSchema,
    required: false,
    default: null,
  })
  newDecision!: ReplayNewDecisionSnapshot | null;

  @Prop({ type: Boolean, required: true, default: false })
  changed!: boolean;

  @Prop({ type: [String], required: true, default: [] })
  changedFields!: string[];

  /** `null` όταν δεν έγινε ποτέ κλήση (π.χ. breaker ανοιχτός). */
  @Prop({ type: ReplayUsageSnapshotSchema, required: false, default: null })
  usage!: ReplayUsageSnapshot | null;

  /** Κωδικός, όχι ελεύθερο κείμενο — π.χ. `SCHEMA_MISMATCH`. */
  @Prop({ type: String, required: false })
  error?: string;

  createdAt?: Date;
}

export const ReplayResultSchema = SchemaFactory.createForClass(ReplayResult);

// Η κύρια ανάγνωση είναι «τα diffs ενός run», σελιδοποιημένα ανά `changed`
// (D34/T89: `GET /admin/replay/:id/results?changed=...`).
ReplayResultSchema.index({ runId: 1, changed: 1 });
