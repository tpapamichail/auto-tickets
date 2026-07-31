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

  /**
   * T72 — Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο: αποστολέας,
   * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
   * ποτέ κλήση.
   *
   * Το system μέρος **δεν** αποθηκεύεται επίτηδες: χτίζεται αποκλειστικά από
   * ρυθμίσεις — καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί (δες το
   * σχόλιο του `buildSystemPrompt`) — και ταυτοποιείται ήδη από τα
   * `promptVersion` + `settingsVersion` της ίδιας εγγραφής.
   *
   * `default: ''` για τις εγγραφές πριν το T72, με το ίδιο σκεπτικό που έχει
   * και το `settingsVersion`: καμία migration, καμία backfill.
   */
  @Prop({ type: String, required: false, default: '' })
  sentPrompt!: string;

  /**
   * T20: `required: false` επίτηδες. Όταν η κλήση δεν έγινε ποτέ (circuit
   * breaker ανοιχτό) ή απέτυχε πριν φτάσει απάντηση, το ειλικρινές
   * περιεχόμενο είναι το κενό string — και το `required` της Mongoose
   * απορρίπτει το κενό string, οπότε θα χανόταν ολόκληρο το audit record
   * ακριβώς στις περιπτώσεις που μας ενδιαφέρουν περισσότερο.
   */
  @Prop({ type: String, required: false, default: '' })
  rawResponse!: string;

  /** `null` σε schema-miss ή όταν δεν ήρθε ποτέ απάντηση (T20). */
  @Prop({ type: SchemaTypes.Mixed, required: false, default: null })
  parsedResult!: Record<string, unknown> | null;

  /** Κενό όταν δεν έγινε κλήση — δες `rawResponse`. */
  @Prop({ type: String, required: false, default: '' })
  model!: string;

  @Prop({ type: Number, required: true })
  inputTokens!: number;

  @Prop({ type: Number, required: true })
  outputTokens!: number;

  @Prop({ type: Number, required: true })
  latencyMs!: number;

  @Prop({ type: String, required: true })
  promptVersion!: string;

  /**
   * T30 (D17): με ποιο snapshot ρυθμίσεων κρίθηκε — ίδιο σκεπτικό με το
   * `promptVersion`, που απαντά «με ποιο prompt». `default: 0` για εγγραφές
   * πριν υπάρξουν εκδόσεις ρυθμίσεων (πριν το D17) — καμία migration.
   */
  @Prop({ type: Number, required: true, default: 0 })
  settingsVersion!: number;

  createdAt?: Date;
}

export const ClassificationAuditSchema =
  SchemaFactory.createForClass(ClassificationAudit);

// Βοηθητικό index για αναζήτηση ιστορικού ανά μήνυμα (δεν είναι unique —
// ενδέχεται να υπάρχουν πολλαπλές κλήσεις/retries για το ίδιο μήνυμα).
//
// Το `createdAt: -1` προστέθηκε για το `findLatestClassification`, που ζητά
// **την τελευταία** ταξινόμηση ενός μηνύματος: χωρίς αυτό το Mongo θα
// ταξινομούσε στη μνήμη κάθε φορά που μια επανάληψη ψάχνει προηγούμενη κρίση.
// Το πρόθεμα `zohoMessageId` καλύπτει και τα σκέτα ερωτήματα ανά μήνυμα, οπότε
// το παλιό μονό index δεν χρειάζεται πια.
ClassificationAuditSchema.index({ zohoMessageId: 1, createdAt: -1 });
