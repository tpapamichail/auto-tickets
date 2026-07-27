import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';

export type ProcessedMessageStatus =
  | 'CLAIMED'
  | 'CLASSIFIED'
  | 'TICKETED'
  | 'APPENDED'
  | 'SKIPPED'
  | 'NEEDS_REVIEW'
  | 'FAILED';

export type DecisionPath = 'RULE' | 'LLM' | 'THREAD_MATCH' | 'FALLBACK' | null;

/**
 * TODO(T20): `ClassificationResult` δεν υπάρχει ακόμη ως τύπος — θα οριστεί
 * στο T19/T20 (classification/llm/classification.schema.ts, zod-derived).
 * Μέχρι τότε το `decision` μένει χαλαρά τυπωμένο και αποθηκεύεται ως
 * `SchemaTypes.Mixed` στη Mongo. Αντικατέστησε το `ClassificationResult`
 * παρακάτω με το πραγματικό τύπο όταν οριστεί, χωρίς να αλλάξει το schema.
 */
export type ClassificationResult = Record<string, unknown>;

export type ProcessedMessageDocument = ProcessedMessage & Document;

@Schema({ collection: 'processed_messages', timestamps: true })
export class ProcessedMessage {
  @Prop({ type: String, required: true })
  zohoMessageId!: string;

  @Prop({ type: String, required: true })
  zohoThreadId!: string;

  @Prop({ type: String, required: true })
  folderId!: string;

  @Prop({ type: String, required: true })
  fromAddress!: string;

  @Prop({ type: String, required: true })
  subject!: string;

  @Prop({ type: Date, required: true, index: true })
  receivedTime!: Date;

  @Prop({
    type: String,
    required: true,
    enum: [
      'CLAIMED',
      'CLASSIFIED',
      'TICKETED',
      'APPENDED',
      'SKIPPED',
      'NEEDS_REVIEW',
      'FAILED',
    ],
  })
  status!: ProcessedMessageStatus;

  @Prop({
    type: String,
    enum: ['RULE', 'LLM', 'THREAD_MATCH', 'FALLBACK', null],
    default: null,
  })
  decisionPath!: DecisionPath;

  @Prop({ type: SchemaTypes.Mixed, default: null })
  decision!: ClassificationResult | null;

  @Prop({ type: String, default: null })
  deskTicketId!: string | null;

  @Prop({ type: Number, required: true, default: 0 })
  attempts!: number;

  @Prop({ type: String, default: null })
  lastError!: string | null;

  @Prop({ type: Boolean, required: true, default: false })
  shadowMode!: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ProcessedMessageSchema =
  SchemaFactory.createForClass(ProcessedMessage);

// UNIQUE, sparse:false (default) ← κρίσιμο για idempotency, δες D9/CLAUDE.md.
ProcessedMessageSchema.index(
  { zohoMessageId: 1 },
  { unique: true, sparse: false },
);

ProcessedMessageSchema.index({ zohoThreadId: 1 });

// Χρειάζεται από τον claim reaper (T14).
ProcessedMessageSchema.index({ status: 1, updatedAt: 1 });
