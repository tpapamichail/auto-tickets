import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import {
  DECISION_PATHS,
  NEEDS_REVIEW_REASONS,
  OPERATOR_ACTION_OUTCOMES,
  OPERATOR_ACTION_TYPES,
  PROCESSED_MESSAGE_STATUSES,
  SKIP_REASONS,
  type DecisionReason,
  type OperatorActionOutcome,
  type OperatorActionType,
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

/**
 * Μια γραμμή του ίχνους ενεργειών χειριστή (D33), **όπως αποθηκεύεται**.
 *
 * Ίδια πεδία με το `OperatorAction` του wire contract, με μία διαφορά: το `at`
 * είναι `Date` εδώ και ISO string εκεί — κανόνας του `@auto-tickets/shared`,
 * τίποτα που να μην επιβιώνει από `JSON.stringify` δεν ταξιδεύει.
 *
 * `_id: false`: οι γραμμές δεν έχουν ταυτότητα — είναι append-only ιστορικό
 * που διαβάζεται με τη σειρά του, ποτέ με αναζήτηση.
 */
@Schema({ _id: false })
export class OperatorActionEntry {
  @Prop({ type: String, required: true, enum: [...OPERATOR_ACTION_TYPES] })
  action!: OperatorActionType;

  @Prop({ type: Date, required: true })
  at!: Date;

  /**
   * Ό,τι ζήτησε ρητά ο χειριστής. `Mixed` για τον ίδιο λόγο με το `decision`:
   * τα πεδία διαφέρουν ανά ενέργεια και αλλάζουν χωρίς migration.
   */
  @Prop({ type: SchemaTypes.Mixed, required: false })
  params?: Record<string, unknown>;

  @Prop({ type: String, required: true, enum: [...OPERATOR_ACTION_OUTCOMES] })
  outcome!: OperatorActionOutcome;

  /** Κωδικοί, ποτέ ελεύθερο κείμενο σφάλματος — ποτέ περιεχόμενο email. */
  @Prop({ type: String, required: false })
  error?: string;
}

export const OperatorActionEntrySchema =
  SchemaFactory.createForClass(OperatorActionEntry);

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

  /**
   * Ο **λόγος** της απόφασης (D37): ο κωδικός του closed enum που έγραψε το
   * finalize για κάθε `SKIP` και κάθε `NEEDS_REVIEW`. Είναι το κλειδί
   * ομαδοποίησης — πάνω του μετράμε και φιλτράρουμε — γι' αυτό και `enum`,
   * ίδιο μοτίβο με το `decisionPath`.
   *
   * **Χωρίς default**, όπως το `skippedRuleKey`: τα υπάρχοντα documents δεν
   * αποκτούν πεδίο (κανένα backfill — η πληροφορία δεν υπάρχει πουθενά για να
   * ανακτηθεί) και η απουσία διαβάζεται σωστά ως «άγνωστος λόγος».
   */
  @Prop({
    type: String,
    required: false,
    enum: [...SKIP_REASONS, ...NEEDS_REVIEW_REASONS, null],
  })
  decisionReason?: DecisionReason | null;

  /**
   * Ο κωδικός **διάγνωσης** δίπλα στον λόγο (D37): όνομα header, pattern
   * ρύθμισης, `schema_miss …`. **Ποτέ περιεχόμενο email** — η εγγύηση
   * επιβάλλεται στην πηγή κάθε `detail` (κανόνες, `parseClassification`).
   *
   * Χωρίς `enum`, σε αντίθεση με το `decisionReason`: είναι ελεύθερος κωδικός
   * και όχι κλειδί ομαδοποίησης.
   */
  @Prop({ type: String, required: false })
  decisionDetail?: string | null;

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

  /**
   * Το **ίχνος των ενεργειών χειριστή** (D33) — append-only, μία γραμμή ανά
   * ενέργεια, με τη σειρά που έγιναν.
   *
   * Γράφεται **μέσα στην ίδια ατομική πράξη** με τη μετάβαση status (δες
   * `applyOperatorAction`): η μετάβαση είναι το κλείδωμα, και ένα ίχνος που
   * γραφόταν χωριστά θα μπορούσε να καταγράψει ενέργεια που δεν έγινε ποτέ.
   *
   * **Χωρίς default**, όπως το `skippedRuleKey` και το `deskWritesEnabled`: τα
   * υπάρχοντα documents δεν αποκτούν πεδίο και δεν χρειάζονται migration· η
   * απουσία διαβάζεται ως «καμία ενέργεια χειριστή», που είναι και η αλήθεια.
   */
  @Prop({ type: [OperatorActionEntrySchema], required: false })
  operatorActions?: OperatorActionEntry[];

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

// D37/T99 — σκόπιμα ΧΩΡΙΣ index στο decisionReason: το decisionPath, το ίδιο
// φίλτρο σήμερα (T42), δεν έχει δικό του index (μόνο το status συμμετέχει σε
// index, συνδυασμένο με updatedAt/receivedTime) — δεν εισάγουμε νέο μοτίβο
// για ένα φίλτρο ίδιας τάξης.
