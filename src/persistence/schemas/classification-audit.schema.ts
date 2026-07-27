import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';

export type ClassificationAuditDocument = ClassificationAudit & Document;

/**
 * Append-only ιστορικό των κλήσεων στο LLM. Καμία ενημέρωση μετά τη
 * δημιουργία, καμία διαγραφή, κανένα TTL index (ρητά, δες CLAUDE.md).
 */
@Schema({
  collection: 'classification_audit',
  timestamps: { createdAt: true, updatedAt: false },
})
export class ClassificationAudit {
  @Prop({ type: String, required: true })
  zohoMessageId!: string;

  @Prop({ type: String, required: true })
  redactedInput!: string;

  @Prop({ type: String, required: true })
  rawResponse!: string;

  // TODO(T20): θα γίνει τυπωμένο όταν οριστεί το ClassificationSchema (zod).
  @Prop({ type: SchemaTypes.Mixed, required: true })
  parsedResult!: Record<string, unknown>;

  @Prop({ type: String, required: true })
  model!: string;

  @Prop({ type: Number, required: true })
  inputTokens!: number;

  @Prop({ type: Number, required: true })
  outputTokens!: number;

  @Prop({ type: Number, required: true })
  latencyMs!: number;

  @Prop({ type: String, required: true })
  promptVersion!: string;

  createdAt?: Date;
}

export const ClassificationAuditSchema =
  SchemaFactory.createForClass(ClassificationAudit);

// Βοηθητικό index για αναζήτηση ιστορικού ανά μήνυμα (δεν είναι unique —
// ενδέχεται να υπάρχουν πολλαπλές κλήσεις/retries για το ίδιο μήνυμα).
ClassificationAuditSchema.index({ zohoMessageId: 1 });
