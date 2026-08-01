import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import {
  REPLAY_RUN_STATUSES,
  type DecisionPath,
  type DepartmentMapping,
  type PriorityMapping,
  type ProcessedMessageStatus,
  type ReplayRunStatus,
  type SkippedRule,
} from '@auto-tickets/shared';

export type ReplayRunDocument = ReplayRun & Document;

/**
 * Τα φίλτρα corpus του run (D34), όπως αποθηκεύονται. `_id: false`: είναι
 * ιδιότητα του run, όχι δική της οντότητα.
 */
@Schema({ _id: false })
export class ReplayFilters {
  @Prop({ type: Date, required: false })
  from?: Date;

  @Prop({ type: Date, required: false })
  to?: Date;

  @Prop({ type: String, required: false })
  status?: ProcessedMessageStatus;

  @Prop({ type: String, required: false })
  decisionPath?: DecisionPath;

  @Prop({ type: Number, required: true })
  limit!: number;
}

export const ReplayFiltersSchema = SchemaFactory.createForClass(ReplayFilters);

/**
 * Το candidate config **όπως επιλύθηκε** (D34) — πλήρες snapshot των τιμών
 * που ίσχυσαν στο run, όχι μόνο τα overrides του χειριστή. Οι τρεις λίστες
 * (D20/D28/D31) μένουν `Mixed`: το ίδιο taxonomy-ελεύθερο σχήμα με τη ρύθμιση
 * που αντιγράφουν, ώστε αλλαγή στη μορφή τους να μη χρειάζεται migration εδώ.
 */
@Schema({ _id: false })
export class ReplayCandidateSnapshot {
  @Prop({ type: String, required: true })
  model!: string;

  @Prop({ type: Number, required: true })
  temperature!: number;

  @Prop({ type: Number, required: true })
  llmSupportConfidenceThreshold!: number;

  @Prop({ type: Number, required: true })
  llmNotSupportConfidenceThreshold!: number;

  @Prop({ type: Number, required: true })
  llmDepartmentConfidenceThreshold!: number;

  @Prop({ type: Number, required: true })
  llmSkippedRuleConfidenceThreshold!: number;

  @Prop({ type: SchemaTypes.Mixed, required: true })
  zohoDeskDepartments!: DepartmentMapping[];

  @Prop({ type: SchemaTypes.Mixed, required: true })
  zohoMailSkippedRules!: SkippedRule[];

  @Prop({ type: SchemaTypes.Mixed, required: true })
  zohoDeskPriorities!: PriorityMapping[];
}

export const ReplayCandidateSnapshotSchema = SchemaFactory.createForClass(
  ReplayCandidateSnapshot,
);

/**
 * Ωμοί μετρητές του run (D34) — δες τα σχόλια του `ReplayRunCounters` στο
 * `@auto-tickets/shared` για τη σημασία κάθε πεδίου. Όλα `default: 0`: ένα
 * φρεσκοδημιουργημένο run δεν έχει ακόμη επεξεργαστεί τίποτα.
 */
@Schema({ _id: false })
export class ReplayCounters {
  @Prop({ type: Number, required: true, default: 0 })
  matched!: number;

  @Prop({ type: Number, required: true, default: 0 })
  eligible!: number;

  @Prop({ type: Number, required: true, default: 0 })
  ineligible!: number;

  @Prop({ type: Number, required: true, default: 0 })
  processed!: number;

  @Prop({ type: Number, required: true, default: 0 })
  changed!: number;

  @Prop({ type: Number, required: true, default: 0 })
  failed!: number;
}

export const ReplayCountersSchema =
  SchemaFactory.createForClass(ReplayCounters);

/**
 * Το πείραμα (D34, T86): φίλτρα corpus, candidate config επιλυμένο, κατάσταση
 * και μετρητές. **Χωρίς TTL** — συνειδητά ίδια πολιτική με το
 * `classification_audit`· διαγράφεται μόνο ρητά (μελλοντική απόφαση).
 *
 * Πλήρης απομόνωση από την παραγωγή (D34): αυτό το document ποτέ δεν
 * αναφέρεται σε `processed_messages`/`classification_audit` με σκοπό
 * μετάλλαξή τους — μόνο ανάγνωση από αλλού.
 */
@Schema({ collection: 'replay_runs', timestamps: true })
export class ReplayRun {
  @Prop({ type: ReplayFiltersSchema, required: true })
  filters!: ReplayFilters;

  @Prop({ type: ReplayCandidateSnapshotSchema, required: true })
  candidateConfig!: ReplayCandidateSnapshot;

  @Prop({
    type: ReplayCountersSchema,
    required: true,
    default: () => ({}),
  })
  counters!: ReplayCounters;

  @Prop({
    type: String,
    required: true,
    enum: [...REPLAY_RUN_STATUSES],
    default: 'PENDING',
  })
  status!: ReplayRunStatus;

  /** Μόνο σε `FAILED` — γιατί σταμάτησε το ίδιο το run (όχι ένα μήνυμα). */
  @Prop({ type: String, required: false })
  error?: string;

  @Prop({ type: String, required: true })
  promptVersion!: string;

  @Prop({ type: Number, required: true })
  settingsVersion!: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ReplayRunSchema = SchemaFactory.createForClass(ReplayRun);

// Η λίστα του `GET /admin/replay` (T89): πάντα φθίνουσα κατά δημιουργία.
ReplayRunSchema.index({ createdAt: -1 });
