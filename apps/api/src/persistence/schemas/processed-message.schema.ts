import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import {
  DECISION_PATHS,
  PROCESSED_MESSAGE_STATUSES,
  type PersistedDecisionPath,
  type ProcessedMessageStatus,
} from '@auto-tickets/shared';
import { Classification } from '../../classification/llm/classification.schema';

/**
 * Οι δύο τιμές του συμβολαίου έρχονται από το `@auto-tickets/shared` (T41) —
 * ίδια λίστα στο enum της Mongo, στο API και στο UI. Το `DecisionPath` εδώ
 * είναι η **αποθηκευμένη** μορφή: περιλαμβάνει το `null` («δεν έχει ληφθεί
 * ακόμη απόφαση»), σε αντίθεση με το `DecisionPath` της pipeline.
 */
export type { ProcessedMessageStatus };

export type DecisionPath = PersistedDecisionPath;

/**
 * Alias του zod-derived τύπου του T19 — μία πηγή αλήθειας. Στη Mongo το πεδίο
 * παραμένει `SchemaTypes.Mixed`, ώστε αλλαγή του taxonomy να μη χρειάζεται
 * migration. Η εξάρτηση δείχνει προς το `classification/`, που είναι pure.
 */
export type ClassificationResult = Classification;

export type ProcessedMessageDocument = ProcessedMessage & Document;

@Schema({ collection: 'processed_messages', timestamps: true })
export class ProcessedMessage {
  @Prop({ type: String, required: true })
  zohoMessageId!: string;

  /**
   * Κενό στο claim: το Zoho δεν επιστρέφει threadId στο `messages/view`.
   * Γεμίζει στο `fetch-content` stage από τα RFC 5322 headers.
   */
  @Prop({ type: String, required: false, default: null })
  zohoThreadId!: string | null;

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
    enum: [...PROCESSED_MESSAGE_STATUSES],
  })
  status!: ProcessedMessageStatus;

  @Prop({
    type: String,
    enum: [...DECISION_PATHS, null],
    default: null,
  })
  decisionPath!: DecisionPath;

  @Prop({ type: SchemaTypes.Mixed, default: null })
  decision!: ClassificationResult | null;

  /**
   * Ποιος κανόνας τακτοποίησης (D28) οδήγησε την έκβαση ενός SKIPPED — το
   * `key` της ρύθμισης, ποτέ Zoho ID. Απαντά στο «γιατί αυτό το email πήγε
   * εκεί» από τη Mongo, που είναι η πηγή αλήθειας, και όχι από τα logs.
   *
   * **Χωρίς default**: τα υπάρχοντα documents δεν αποκτούν πεδίο, και η
   * απουσία του διαβάζεται σωστά ως «καμία τακτοποίηση με κανόνα». Το
   * `finalize` γράφει ρητό `null` σε κάθε άλλη έκβαση, ώστε μια επανάληψη να
   * μην κληρονομεί το κλειδί προηγούμενης απόπειρας.
   */
  @Prop({ type: String, required: false })
  skippedRuleKey?: string | null;

  @Prop({ type: String, default: null })
  deskTicketId!: string | null;

  @Prop({ type: Number, required: true, default: 0 })
  attempts!: number;

  @Prop({ type: String, default: null })
  lastError!: string | null;

  @Prop({ type: Boolean, required: true, default: false })
  shadowMode!: boolean;

  /**
   * Ήταν ανοιχτές οι εγγραφές προς το Zoho Desk όταν έτρεξε αυτό το μήνυμα
   * (D29); Χωρίς αυτό το πεδίο, ένα `TICKETED` με `deskTicketId: null` θα ήταν
   * για πάντα αδιάκριτο από αποτυχία του Desk — τα warnings του act stage
   * μένουν στα logs και δεν γράφονται εδώ.
   *
   * **Χωρίς default, όπως το `skippedRuleKey`**: τα υπάρχοντα documents δεν
   * αποκτούν πεδίο και δεν χρειάζονται migration. Η απουσία διαβάζεται ως
   * `true` — και όντως έτσι ήταν, αφού η ρύθμιση δεν υπήρχε καν όταν
   * γράφτηκαν.
   *
   * Δεν είναι δεύτερο `shadowMode`: εκεί δεν έγινε **τίποτα** προς τα έξω,
   * ενώ εδώ το Zoho Mail άλλαξε κανονικά.
   */
  @Prop({ type: Boolean, required: false })
  deskWritesEnabled?: boolean;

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

// Η λίστα του `GET /admin/messages` (T42): φίλτρο σε `status`, ταξινόμηση
// πάντα σε `receivedTime` φθίνουσα. Το index του reaper δεν την καλύπτει —
// τελειώνει σε `updatedAt` — οπότε χωρίς αυτό κάθε σελίδα θα ταξινομούνταν
// στη μνήμη. Το σκέτο `receivedTime` (index του πεδίου) καλύπτει την
// αφιλτράριστη προβολή.
ProcessedMessageSchema.index({ status: 1, receivedTime: -1 });
