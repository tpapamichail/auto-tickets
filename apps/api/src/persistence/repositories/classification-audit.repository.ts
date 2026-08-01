import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type {
  DecisionPath,
  PersistedDecisionPath,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';

import { ClassificationAudit } from '../schemas/classification-audit.schema';

export interface AuditRecord {
  zohoMessageId: string;
  redactedInput: string;
  /**
   * T72 — Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο: αποστολέας,
   * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
   * ποτέ κλήση.
   *
   * Το system μέρος **δεν** αποθηκεύεται: χτίζεται αποκλειστικά από ρυθμίσεις,
   * καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί, και ταυτοποιείται ήδη
   * από τα `promptVersion` + `settingsVersion` της ίδιας εγγραφής.
   */
  sentPrompt: string;
  /** Κενό όταν δεν υπήρξε ποτέ απάντηση (breaker ανοιχτό, timeout, σφάλμα). */
  rawResponse: string;
  /** `null` όταν η απάντηση δεν πέρασε το `ClassificationSchema` ή δεν ήρθε ποτέ. */
  parsedResult: Record<string, unknown> | null;
  /** Κενό όταν δεν έγινε κλήση — δεν υπάρχει μοντέλο να αναφερθεί. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  promptVersion: string;
  /** T30 (D17): το `version` του `SettingsSnapshot` που ίσχυε γι' αυτή την κλήση. */
  settingsVersion: number;
}

// ── Corpus του replay lab (D34, T87) ────────────────────────────
//
// Καθαρές αναγνώσεις — τίποτα εδώ δεν γράφει, δεν αλλάζει και δεν διαγράφει.
// Το append-only του `classification_audit` μένει άθικτο (D34: «καμία
// μετάλλαξη σε processed_messages, classification_audit, thread_ticket_map»).

/**
 * Τα φίλτρα με τα οποία ένα run διαλέγει corpus. Τα τρία από τα τέσσερα
 * (`from`/`to`, `status`, `decisionPath`) είναι ιδιότητες του **μηνύματος**,
 * όχι της κλήσης — ζουν στο `processed_messages` και έρχονται με join. Κανένα
 * νέο πεδίο δεν προστίθεται στο audit γι' αυτά (D34/T87).
 */
export interface ReplayCorpusFilter {
  /** Κάτω όριο του `receivedTime` του μηνύματος, συμπεριληπτικά. */
  from?: Date;
  /** Άνω όριο του `receivedTime` του μηνύματος, συμπεριληπτικά. */
  to?: Date;
  status?: ProcessedMessageStatus;
  decisionPath?: DecisionPath;
  /** Ήδη ψαλιδισμένο στο `REPLAY_MAX_MESSAGES` από τον καλούντα (D34). */
  limit: number;
}

/**
 * Ένα επιλέξιμο μήνυμα του corpus: η **τελευταία** εγγραφή audit του, μαζί με
 * την απόφαση που έχει σήμερα το `processed_messages`.
 *
 * Είναι ακριβώς ό,τι χρειάζεται ο executor (T88) για να ξανατρέξει την
 * ταξινόμηση και να γράψει το diff: το `sentPrompt` για το user message, το
 * `classification` + `status`/`decisionPath` ως «παλιά απόφαση», και το
 * αποθηκευμένο usage για την εκτίμηση κόστους.
 */
export interface ReplayCorpusEntry {
  /** Το `_id` της εγγραφής audit, ως string — reference, ποτέ αντίγραφο (D34). */
  auditId: string;
  zohoMessageId: string;
  /** Μη κενό εξ ορισμού: το κενό είναι ακριβώς ο ορισμός του μη επιλέξιμου. */
  sentPrompt: string;
  /** Η ταξινόμηση εκείνης της κλήσης· `null` όταν δεν παρήγαγε ποτέ έγκυρη. */
  classification: Record<string, unknown> | null;
  /** Το usage της **αρχικής** κλήσης — βάση της εκτίμησης του preview. */
  inputTokens: number;
  outputTokens: number;
  status: ProcessedMessageStatus;
  decisionPath: PersistedDecisionPath;
}

/**
 * Το corpus ενός run. `matched === entries.length + ineligible` **πάντα**: το
 * `limit` ψαλιδίζει το corpus, όχι τα επιλέξιμα, ώστε οι τρεις αριθμοί που
 * βλέπει ο χειριστής να αθροίζονται (D34: «ένα run που λέει "έλεγξα 300" ενώ
 * προσπέρασε 40 είναι ψέμα»).
 */
export interface ReplayCorpus {
  /** Πόσα μηνύματα ταίριαξαν στα φίλτρα (μετά το ψαλίδι του `limit`). */
  matched: number;
  /** Πόσα από αυτά δεν έχουν `sentPrompt` — μετρημένα, όχι σιωπηλά χαμένα. */
  ineligible: number;
  /** Τα επιλέξιμα, νεότερο `receivedTime` πρώτο. */
  entries: ReplayCorpusEntry[];
}

/** Το σχήμα μιας γραμμής του aggregation του corpus. */
interface CorpusRow {
  _id: string;
  auditId: unknown;
  sentPrompt?: string;
  parsedResult?: Record<string, unknown> | null;
  inputTokens?: number;
  outputTokens?: number;
  message: {
    status: ProcessedMessageStatus;
    decisionPath: PersistedDecisionPath;
  };
}

/**
 * Append-only. Δεν εκθέτει καμία μέθοδο update/delete πάνω σε υπάρχουσα
 * εγγραφή — μόνο δημιουργία νέας.
 */
@Injectable()
export class ClassificationAuditRepository {
  constructor(
    @InjectModel(ClassificationAudit.name)
    private readonly model: Model<ClassificationAudit>,
  ) {}

  /**
   * `Model<ClassificationAudit>` (χωρίς `& Document`) εδώ επίτηδες: το
   * σχήμα έχει πεδίο `model` (όνομα LLM μοντέλου) που συγκρούεται με τη
   * μέθοδο `Document.prototype.model` — με `ClassificationAuditDocument`
   * το `create()` απορρίπτει το `AuditRecord` ως ασύμβατο τύπο.
   */
  async append(record: AuditRecord): Promise<void> {
    await this.model.create(record);
  }

  /**
   * Η **τελευταία έγκυρη ταξινόμηση** του μηνύματος, ή `null` αν δεν υπάρχει.
   *
   * Υπάρχει για να είναι το retry ντετερμινιστικό: όταν αποτύχει ένα στάδιο
   * *μετά* την ταξινόμηση (π.χ. το `act` με HTTP 422), η επόμενη προσπάθεια
   * ξαναδιαβάζει από εδώ αντί να ξαναρωτήσει το μοντέλο. Χωρίς αυτό, ένα
   * αδύναμο μοντέλο μπορεί να απαντήσει το αντίθετο με την ίδια βεβαιότητα και
   * η δεύτερη προσπάθεια να αρχειοθετήσει σιωπηλά αίτημα πελάτη.
   *
   * Δεν παραβιάζει το append-only: είναι καθαρή ανάγνωση.
   *
   * **Δύο φίλτρα, και τα δύο σκόπιμα:**
   * - `parsedResult: { $ne: null }` — εγγραφές χωρίς ταξινόμηση (breaker
   *   ανοιχτό, timeout, schema-miss) δεν είναι κρίση του μοντέλου· αν
   *   μετρούσαν, μια αποτυχία θα «έσβηνε» έγκυρη προηγούμενη ταξινόμηση.
   * - `promptVersion` — ταξινόμηση που βγήκε με άλλο prompt δεν είναι η ίδια
   *   απόφαση. Αυτή είναι και η **απάντηση στο ερώτημα του ορίου ηλικίας**:
   *   δεν μπαίνει χρονικό όριο. Το email είναι αμετάβλητο, άρα μια ταξινόμηση
   *   του ίδιου κειμένου με το ίδιο prompt είναι εξίσου έγκυρη σήμερα και σε
   *   έναν μήνα· αυτό που την ακυρώνει είναι η αλλαγή του συμβολαίου, όχι το
   *   πέρασμα του χρόνου. Ένα αυθαίρετο κατώφλι θα ήταν είτε πολύ μικρό (και
   *   θα επανέφερε τη μη ντετερμινιστικότητα μέσα στο παράθυρο backoff του
   *   BullMQ) είτε πολύ μεγάλο (και δεν θα έκοβε τίποτα).
   *
   * Το `model` **δεν** μπαίνει στο φίλτρο επίτηδες: το OpenRouter επιστρέφει
   * το όνομα του μοντέλου που τελικά απάντησε, που μπορεί να διαφέρει από το
   * `OPENROUTER_MODEL` (routing, `:free` παραλλαγές). Σύγκριση με το config θα
   * αστοχούσε σχεδόν πάντα και η επαναχρησιμοποίηση δεν θα γινόταν ποτέ.
   */
  /**
   * **Όλες** οι εγγραφές ενός μηνύματος, νεότερη πρώτη — το ιστορικό που
   * δείχνει η λεπτομέρεια του `GET /admin/messages/:id` (T42).
   *
   * Σε αντίθεση με το `findLatestClassification`, **δεν** φιλτράρει τίποτα:
   * οι κλήσεις που δεν έφεραν ποτέ απάντηση (breaker ανοιχτός, timeout,
   * schema-miss) είναι ακριβώς αυτό που ψάχνει όποιος ρωτά «γιατί αυτό το
   * email κατέληξε εκεί;». Καθαρή ανάγνωση, το append-only μένει άθικτο.
   *
   * Το index `{ zohoMessageId: 1, createdAt: -1 }` καλύπτει και φίλτρο και
   * ταξινόμηση.
   */
  async findByZohoMessageId(
    zohoMessageId: string,
  ): Promise<ClassificationAudit[]> {
    return this.model
      .find({ zohoMessageId })
      .sort({ createdAt: -1 })
      .lean<ClassificationAudit[]>()
      .exec();
  }

  async findLatestClassification(
    zohoMessageId: string,
    promptVersion: string,
  ): Promise<Record<string, unknown> | null> {
    const latest = await this.model
      .findOne({ zohoMessageId, promptVersion, parsedResult: { $ne: null } })
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    return latest?.parsedResult ?? null;
  }

  /**
   * Το corpus ενός replay run (D34, T87) — **καθαρή ανάγνωση**, όπως όλα εδώ.
   *
   * Τρία πράγματα που δεν είναι προφανή στο pipeline:
   *
   * 1. **Μία εγγραφή ανά μήνυμα, η τελευταία.** Ένα μήνυμα μπορεί να έχει
   *    πολλές κλήσεις (retries, rerun του D33). Το πείραμα συγκρίνει με ό,τι
   *    ίσχυσε τελικά, όχι με μια ενδιάμεση απόπειρα — γι' αυτό `$sort` σε
   *    `{ zohoMessageId, createdAt: -1 }` (καλύπτεται από το υπάρχον index)
   *    και `$first` στο `$group`. Συνέπεια που αξίζει να λέγεται δυνατά: αν η
   *    **τελευταία** κλήση δεν έφτασε ποτέ στο μοντέλο (breaker ανοιχτός), το
   *    μήνυμα είναι μη επιλέξιμο ακόμη κι αν μια παλιότερη κλήση είχε
   *    `sentPrompt`. Το εναλλακτικό —«ψάξε πίσω μέχρι να βρεις κάτι
   *    αναπαράξιμο»— θα σύγκρινε τη νέα κρίση με απόφαση που δεν είναι αυτή
   *    που πήρε το σύστημα.
   * 2. **Τα φίλτρα ζουν στο μήνυμα.** Το audit δεν έχει `receivedTime`,
   *    `status` ή `decisionPath` και δεν αποκτά (T87): έρχονται με `$lookup`
   *    στο `processed_messages`, πάνω στο unique `zohoMessageId`. Το `$unwind`
   *    χωρίς `preserveNullAndEmptyArrays` πετά τα ορφανά audit records —
   *    χωρίς την παλιά απόφαση δεν υπάρχει σύγκριση να γίνει.
   * 3. **Το `limit` ψαλιδίζει το corpus, όχι τα επιλέξιμα.** Έτσι
   *    `matched === eligible + ineligible` πάντα, και οι τρεις αριθμοί του
   *    preview αθροίζονται σε αυτό που θα τρέξει.
   *
   * Κόστος: το `$group` περνά όλο το `classification_audit` (με τη σειρά του
   * index, χωρίς in-memory sort) και το τελικό `$sort` σε `receivedTime`
   * γίνεται στη μνήμη πάνω σε **ένα** έγγραφο ανά μήνυμα. Για την τάξη
   * μεγέθους του συστήματος αυτό είναι φθηνότερο από ένα δεύτερο index
   * αποκλειστικά για το replay, που τρέχει σπάνια (D34, «το τίμημα»).
   */
  async selectReplayCorpus(filter: ReplayCorpusFilter): Promise<ReplayCorpus> {
    const rows = await this.model
      .aggregate<CorpusRow>([
        { $sort: { zohoMessageId: 1, createdAt: -1 } },
        {
          $group: {
            _id: '$zohoMessageId',
            auditId: { $first: '$_id' },
            sentPrompt: { $first: '$sentPrompt' },
            parsedResult: { $first: '$parsedResult' },
            inputTokens: { $first: '$inputTokens' },
            outputTokens: { $first: '$outputTokens' },
          },
        },
        {
          $lookup: {
            // Το όνομα της collection του `ProcessedMessage` — δες
            // `processed-message.schema.ts`. Το join είναι **μόνο** ανάγνωση.
            from: 'processed_messages',
            localField: '_id',
            foreignField: 'zohoMessageId',
            as: 'message',
          },
        },
        { $unwind: '$message' },
        { $match: messageMatch(filter) },
        { $sort: { 'message.receivedTime': -1 } },
        { $limit: filter.limit },
      ])
      .exec();

    const entries: ReplayCorpusEntry[] = [];
    let ineligible = 0;

    for (const row of rows) {
      // D30: επιλέξιμο σημαίνει «υπάρχει user message να ξανασταλεί». Κενό ή
      // μόνο κενά δεν είναι prompt — ίδιος κανόνας με το `isPresent` των
      // ρυθμίσεων, και ο λόγος που οι εγγραφές πριν το T72 μετρώνται εδώ.
      if ((row.sentPrompt ?? '').trim() === '') {
        ineligible += 1;
        continue;
      }

      entries.push({
        auditId: String(row.auditId),
        zohoMessageId: row._id,
        sentPrompt: row.sentPrompt as string,
        classification: row.parsedResult ?? null,
        inputTokens: row.inputTokens ?? 0,
        outputTokens: row.outputTokens ?? 0,
        status: row.message.status,
        decisionPath: row.message.decisionPath ?? null,
      });
    }

    return { matched: rows.length, ineligible, entries };
  }
}

/**
 * Τα φίλτρα του run πάνω στο **joined** μήνυμα. Κλειδιά μπαίνουν μόνο όταν
 * δόθηκαν: ένα `{ status: undefined }` στη Mongo σημαίνει «status που δεν
 * υπάρχει», δηλαδή θα επέστρεφε πάντα κενό corpus.
 */
function messageMatch(filter: ReplayCorpusFilter): Record<string, unknown> {
  const match: Record<string, unknown> = {};

  if (filter.from !== undefined || filter.to !== undefined) {
    const range: Record<string, Date> = {};
    if (filter.from !== undefined) {
      range.$gte = filter.from;
    }
    if (filter.to !== undefined) {
      range.$lte = filter.to;
    }
    match['message.receivedTime'] = range;
  }

  if (filter.status !== undefined) {
    match['message.status'] = filter.status;
  }

  if (filter.decisionPath !== undefined) {
    match['message.decisionPath'] = filter.decisionPath;
  }

  return match;
}
