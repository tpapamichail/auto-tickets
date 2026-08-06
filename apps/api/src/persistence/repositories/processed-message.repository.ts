import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type {
  DecisionReason,
  OperatorAction,
  OperatorActionOutcome,
  OperatorActionType,
} from '@auto-tickets/shared';

import {
  ClassificationResult,
  DecisionPath,
  OperatorActionEntry,
  ProcessedMessage,
  ProcessedMessageDocument,
  ProcessedMessageStatus,
} from '../schemas/processed-message.schema';

const MONGO_DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * Οι μόνες καταστάσεις από τις οποίες επιτρέπεται μετάβαση σε `SKIPPED`.
 *
 * `CLAIMED` σημαίνει «καμία απόφαση δεν έχει ληφθεί ακόμη» — μόνο εκεί είναι
 * το `SKIPPED` πρώτη απόφαση και όχι σβήσιμο προηγούμενης. Ο claim reaper
 * (D9) δεν επαναφέρει ποτέ μήνυμα σε `CLAIMED`: διαβάζει μόνο όσα έμειναν
 * εκεί και τα ξαναβάζει στην ουρά, οπότε αυτός ο κανόνας δεν αγγίζει το
 * δίχτυ του.
 */
const SKIPPED_ALLOWED_FROM: readonly ProcessedMessageStatus[] = ['CLAIMED'];

export interface ClaimInput {
  zohoMessageId: string;
  folderId: string;
  fromAddress: string;
  subject: string;
  receivedTime: Date;
  shadowMode: boolean;
}

export interface StatusPatch {
  status: ProcessedMessageStatus;
  decisionPath?: DecisionPath;
  /**
   * Το νήμα το ξέρει μόνο η pipeline: το claim γίνεται πριν κατέβουν τα RFC
   * 5322 headers, και το Zoho δεν δίνει threadId στο `messages/view`.
   */
  zohoThreadId?: string | null;
  decision?: ClassificationResult | null;
  /**
   * Το `key` του κανόνα τακτοποίησης που οδήγησε την έκβαση ενός SKIPPED
   * (D28). Ρητό `null` σε κάθε άλλη έκβαση — ίδιο μοτίβο με το `decision`,
   * ώστε μια επανάληψη να μην κληρονομεί το κλειδί προηγούμενης απόπειρας.
   */
  skippedRuleKey?: string | null;
  /**
   * Ο λόγος της απόφασης (D37) — ο κωδικός του closed enum για κάθε `SKIP` και
   * κάθε `NEEDS_REVIEW`. Ρητό `null` σε κάθε άλλη έκβαση, ίδιο μοτίβο με το
   * `skippedRuleKey`: μια επανάληψη δεν κληρονομεί τον λόγο προηγούμενης
   * απόπειρας.
   */
  decisionReason?: DecisionReason | null;
  /**
   * Ο κωδικός διάγνωσης δίπλα στον λόγο (D37) — **ποτέ περιεχόμενο email**.
   * Ίδια σύμβαση `null` με το `decisionReason`, και `null` επίσης όταν η
   * απόφαση δεν κουβαλά καθόλου `detail`.
   */
  decisionDetail?: string | null;
  deskTicketId?: string | null;
  lastError?: string | null;
  /**
   * Το `shadowMode` γράφεται και στο claim (T13, από config) αλλά ξαναγράφεται
   * στο finalize (T22): εκεί την αλήθεια την ξέρει το `act` stage, που είναι το
   * μοναδικό σημείο ελέγχου του `SHADOW_MODE` και πέφτει σε shadow ακόμη κι
   * όταν το config δεν διαβάζεται. Χωρίς αυτό, μια αναφορά shadow θα μετρούσε
   * ως «πραγματική ενέργεια» κάτι που ποτέ δεν εκτελέστηκε.
   */
  shadowMode?: boolean;
  /**
   * D29 — τι ίσχυε για τις εγγραφές προς το Desk. Το γράφει το finalize (T69)
   * παίρνοντάς το **αυτούσιο από το `ActResult`**, ποτέ από τις ρυθμίσεις:
   * μόνο το act stage ξέρει τι ίσχυε τη στιγμή της εκτέλεσης.
   */
  deskWritesEnabled?: boolean;
}

/**
 * Μια ενέργεια χειριστή ως **μία ατομική πράξη** (D33): μετάβαση status υπό
 * συνθήκη, συν το ίχνος της, συν ό,τι άλλο γράφει η ενέργεια.
 */
export interface OperatorActionInput {
  zohoMessageId: string;
  /**
   * Το status που **πρέπει** να έχει το μήνυμα για να εκτελεστεί η ενέργεια —
   * σήμερα πάντα `NEEDS_REVIEW` (D33 v1). Μπαίνει στο φίλτρο του
   * `findOneAndUpdate`, όχι σε προηγούμενη ανάγνωση: εκεί ακριβώς είναι το
   * κλείδωμα.
   */
  from: ProcessedMessageStatus;
  to: ProcessedMessageStatus;
  action: OperatorActionType;
  /** Ό,τι ζήτησε ρητά ο χειριστής — γράφεται αυτούσιο στο ίχνος. */
  params?: Record<string, unknown>;
  /**
   * Ό,τι άλλο αλλάζει η **ίδια** ενέργεια: `decisionPath: 'OPERATOR'`, το
   * ticket του approve, το κλειδί που καθαρίζεται. Ξεχωριστό από το status
   * ώστε να μην μπορεί μια ενέργεια να γράψει status παρακάμπτοντας το `to`.
   */
  patch?: Omit<StatusPatch, 'status'>;
}

/**
 * Το ίχνος ενός μηνύματος **στη μορφή του wire** (D33): ISO ημερομηνίες, τίποτα
 * που να μην επιβιώνει από `JSON.stringify`.
 *
 * Ζει εδώ και όχι σε controller επειδή το ίδιο ίχνος το επιστρέφουν και οι
 * τρεις ενέργειες — μία μετάφραση, μία πηγή αλήθειας.
 */
export function toOperatorActions(
  entries: readonly OperatorActionEntry[] | undefined,
): OperatorAction[] {
  return (entries ?? []).map((entry) => ({
    action: entry.action,
    at: entry.at instanceof Date ? entry.at.toISOString() : String(entry.at),
    ...(entry.params !== undefined && entry.params !== null
      ? { params: entry.params }
      : {}),
    outcome: entry.outcome,
    ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
  }));
}

/**
 * Τα φίλτρα της λίστας του T42 — **όλα προαιρετικά και όλα με AND** μεταξύ
 * τους. Οι ημερομηνίες είναι `Date`: η μετατροπή από ISO γίνεται στο
 * controller, το repository δεν παρσάρει κείμενο χρήστη.
 */
export interface MessageListFilter {
  status?: ProcessedMessageStatus;
  /** Μόνο γνωστό μονοπάτι — το `null` δεν είναι φίλτρο, είναι απουσία. */
  decisionPath?: Exclude<DecisionPath, null>;
  /** Ο λόγος της απόφασης (D37/T99) — closed enum, ίδιο μοτίβο με `decisionPath`. */
  reason?: DecisionReason;
  /** Substring σε `subject` ή `fromAddress`, case-insensitive. */
  q?: string;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface MessageListPage {
  items: ProcessedMessage[];
  /** Πόσα ταιριάζουν συνολικά στα φίλτρα — όχι πόσα γύρισε η σελίδα. */
  total: number;
}

/**
 * Ωμά counts του παραθύρου: **μόνο** τα κλειδιά που εμφανίστηκαν. Η
 * συμπλήρωση με μηδενικά είναι δουλειά του `StatsService` — το repository δεν
 * ξέρει ποιο enum θέλει να δει το UI.
 */
export interface MessageCounts {
  total: number;
  byStatus: Record<string, number>;
  byDecisionPath: Record<string, number>;
  shadow: number;
}

interface CountBucket {
  _id: string | null;
  count: number;
}

interface CountsFacet {
  total: { count: number }[];
  byStatus: CountBucket[];
  byDecisionPath: CountBucket[];
  shadow: { count: number }[];
}

/**
 * Το `q` έρχεται από τον χρήστη και καταλήγει σε `$regex`. Χωρίς escaping ένα
 * `.*` θα επέστρεφε τα πάντα ως «αναζήτηση» και ένα `(` θα έριχνε το endpoint
 * με σφάλμα κακού regex της Mongo — δηλαδή injection στη μηχανή αναζήτησης.
 */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function bucketsToRecord(buckets: CountBucket[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const bucket of buckets) {
    // `null` = καμία απόφαση ακόμη· δεν είναι τιμή enum και δεν μετριέται.
    if (bucket._id === null) {
      continue;
    }
    counts[bucket._id] = bucket.count;
  }
  return counts;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === MONGO_DUPLICATE_KEY_ERROR_CODE
  );
}

@Injectable()
export class ProcessedMessageRepository {
  private readonly logger = new Logger(ProcessedMessageRepository.name);

  constructor(
    @InjectModel(ProcessedMessage.name)
    private readonly model: Model<ProcessedMessageDocument>,
  ) {}

  /** true = πιάστηκε τώρα, false = υπήρχε ήδη (idempotent claim). */
  async claim(input: ClaimInput): Promise<boolean> {
    try {
      await this.model.create({
        ...input,
        status: 'CLAIMED',
        decisionPath: null,
        decision: null,
        deskTicketId: null,
        attempts: 0,
        lastError: null,
      });
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Γράφει το τελικό status. Επιστρέφει `true` αν η εγγραφή εφαρμόστηκε.
   *
   * **Το `SKIPPED` είναι μονότονο** (δες `SKIPPED_ALLOWED_FROM`): γράφεται
   * μόνο πάνω σε μήνυμα που είναι ακόμη `CLAIMED`. Το φίλτρο μπαίνει μέσα
   * στο ίδιο το `updateOne` — όχι read-then-write — ώστε ο έλεγχος να είναι
   * **ατομικός**: δύο workers μπορούν να τρέχουν το ίδιο μήνυμα ταυτόχρονα
   * και ένα read-then-write θα άφηνε παράθυρο ανάμεσα στην ανάγνωση και την
   * εγγραφή, ακριβώς εκεί που δεν πρέπει.
   *
   * Ο λόγος είναι πραγματικό περιστατικό: αποτυχία του `act` άφησε το μήνυμα
   * σε `NEEDS_REVIEW`, η επόμενη προσπάθεια πήρε αντίθετη απάντηση από το
   * μοντέλο και έγραψε `SKIPPED` από πάνω — αίτημα πελάτη αρχειοθετήθηκε
   * σιωπηλά. Η αντίστροφη κατεύθυνση (`NEEDS_REVIEW` → `TICKETED`) μένει
   * ελεύθερη: επιτυχημένη επανάληψη είναι η επιθυμητή έκβαση.
   *
   * Ο επιστρεφόμενος `boolean` δεν είναι διακοσμητικός: το `finalize` δεν
   * επιτρέπεται να μετακινήσει το email σε φάκελο όταν το status δεν
   * γράφτηκε, αλλιώς το μήνυμα θα εξαφανιζόταν από το inbox με τη Mongo να
   * λέει κάτι άλλο.
   */
  async markStatus(
    zohoMessageId: string,
    patch: StatusPatch,
  ): Promise<boolean> {
    const filter =
      patch.status === 'SKIPPED'
        ? { zohoMessageId, status: { $in: SKIPPED_ALLOWED_FROM } }
        : { zohoMessageId };

    // `matchedCount` και όχι `modifiedCount`: patch ίδιος με ό,τι υπάρχει ήδη
    // δεν τροποποιεί τίποτα, αλλά η μετάβαση έγινε κανονικά δεκτή.
    const result = await this.model.updateOne(filter, { $set: patch }).exec();

    if (result.matchedCount > 0) {
      return true;
    }

    await this.warnBlockedTransition(zohoMessageId, patch.status);
    return false;
  }

  /**
   * Η μπλοκαρισμένη μετάβαση **πρέπει να φαίνεται**. Η επιπλέον ανάγνωση
   * γίνεται μόνο σε αυτό το μονοπάτι, οπότε δεν κοστίζει τίποτα στη ροή που
   * πετυχαίνει.
   */
  private async warnBlockedTransition(
    zohoMessageId: string,
    target: ProcessedMessageStatus,
  ): Promise<void> {
    const current = await this.model
      .findOne({ zohoMessageId })
      .select('status')
      .lean()
      .exec();

    this.logger.warn(
      `[${zohoMessageId}] Η μετάβαση σε ${target} δεν εφαρμόστηκε — ` +
        `η τρέχουσα κατάσταση είναι ${current?.status ?? 'ΑΓΝΩΣΤΗ (δεν υπάρχει εγγραφή)'}. ` +
        'Το μήνυμα μένει ως έχει.',
    );
  }

  /**
   * **Η μετάβαση status είναι το κλείδωμα** των ενεργειών χειριστή (D33).
   *
   * Ένα `findOneAndUpdate` με το τρέχον status στη **συνθήκη**, που στην ίδια
   * πράξη κάνει push τη γραμμή του ίχνους. Καμία ανάγνωση πριν το γράψιμο: ένα
   * read-then-write θα άφηνε παράθυρο ανάμεσα στα δύο, ακριβώς εκεί που δύο
   * κλικ (ή δύο καρτέλες, ή ένα retry) θα εκτελούσαν την ενέργεια δεύτερη
   * φορά. Δεν χρειάζεται κατανεμημένο lock — η Mongo δίνει την ατομικότητα και
   * το status είναι ήδη η πηγή αλήθειας.
   *
   * `null` σημαίνει «δεν έγινε τίποτα»: το μήνυμα δεν υπάρχει ή δεν είναι πια
   * στο status που απαιτεί η ενέργεια. Ο καλών το μεταφράζει σε `409`.
   *
   * Η γραμμή του ίχνους γράφεται με `outcome: 'PENDING'`: τη στιγμή της
   * μετάβασης δεν έχει εκτελεστεί ακόμη ούτε η έκβαση στο Mail ούτε το
   * enqueue, και ένα ίχνος που ισχυριζόταν επιτυχία πριν την ώρα του θα ήταν
   * χειρότερο από απουσία ίχνους. Το κλείνει το
   * {@link completeOperatorAction}.
   */
  async applyOperatorAction(
    input: OperatorActionInput,
  ): Promise<ProcessedMessage | null> {
    const entry: OperatorActionEntry = {
      action: input.action,
      at: new Date(),
      ...(input.params !== undefined ? { params: input.params } : {}),
      outcome: 'PENDING',
    };

    const updated = await this.model
      .findOneAndUpdate(
        { zohoMessageId: input.zohoMessageId, status: input.from },
        {
          $set: { ...(input.patch ?? {}), status: input.to },
          $push: { operatorActions: entry },
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      await this.warnBlockedTransition(input.zohoMessageId, input.to);
    }

    return updated;
  }

  /**
   * Κλείνει τη γραμμή του ίχνους που άνοιξε το {@link applyOperatorAction}:
   * τι απέγινε η ενέργεια, και ο κωδικός του σφάλματος αν κάτι δεν πήγε ως το
   * τέλος.
   *
   * **Δεν αγγίζει το status** — και αυτό είναι το συμβόλαιο του finalize
   * αυτούσιο: η αποτυχία της έκβασης δεν αναιρεί μια απόφαση που έχει ήδη
   * γραφτεί. Η αποτυχία γίνεται ορατή στο ίχνος, όχι με επαναφορά.
   *
   * Ο δείκτης είναι η θέση της γραμμής στο `operatorActions[]` — το ίχνος
   * είναι append-only, οπότε ο δείκτης που επέστρεψε η μετάβαση παραμένει
   * έγκυρος.
   */
  async completeOperatorAction(
    zohoMessageId: string,
    index: number,
    outcome: OperatorActionOutcome,
    error?: string,
  ): Promise<void> {
    await this.model
      .updateOne(
        { zohoMessageId },
        {
          $set: {
            [`operatorActions.${index}.outcome`]: outcome,
            ...(error !== undefined
              ? { [`operatorActions.${index}.error`]: error }
              : {}),
          },
        },
      )
      .exec();
  }

  /**
   * Η εγγραφή του claim — **η μόνη πηγή** για τα μεταδεδομένα του μηνύματος
   * μέσα στον worker. Το triage job κουβαλά σκέτο `zohoMessageId` (T11: ποτέ
   * περιεχόμενο email στην ουρά), οπότε ο αποστολέας, το θέμα, το thread και
   * ο φάκελος διαβάζονται από εδώ αντί να ζητηθούν ξανά από το Zoho.
   *
   * `null` σημαίνει «δεν υπάρχει claim»: δεν είναι κανονική κατάσταση, αφού
   * το claim προηγείται πάντα του enqueue (D9).
   */
  async findByMessageId(
    zohoMessageId: string,
  ): Promise<ProcessedMessage | null> {
    return this.model.findOne({ zohoMessageId }).exec();
  }

  async findStale(
    status: 'CLAIMED',
    olderThan: Date,
    limit: number,
  ): Promise<ProcessedMessage[]> {
    return this.model
      .find({ status, updatedAt: { $lt: olderThan } })
      .limit(limit)
      .exec();
  }

  async incrementAttempts(zohoMessageId: string): Promise<number> {
    const updated = await this.model
      .findOneAndUpdate(
        { zohoMessageId },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' },
      )
      .exec();

    if (!updated) {
      throw new Error(`ProcessedMessage δεν βρέθηκε: ${zohoMessageId}`);
    }

    return updated.attempts;
  }

  async findForReport(from: Date, to: Date): Promise<ProcessedMessage[]> {
    return this.model.find({ receivedTime: { $gte: from, $lte: to } }).exec();
  }

  /**
   * Η λίστα του `GET /admin/messages` (T42): φιλτραρισμένη σελίδα με το
   * νεότερο `receivedTime` πρώτο, **συν** το πλήθος όσων ταιριάζουν.
   *
   * Read-only. Το `countDocuments` τρέχει με το ίδιο φίλτρο και όχι πάνω στα
   * items: αλλιώς το UI δεν θα ήξερε ποτέ πόσες σελίδες υπάρχουν.
   */
  async list(filter: MessageListFilter): Promise<MessageListPage> {
    const query = buildListQuery(filter);
    const skip = (filter.page - 1) * filter.pageSize;

    const [items, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ receivedTime: -1 })
        .skip(skip)
        .limit(filter.pageSize)
        .lean<ProcessedMessage[]>()
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);

    return { items, total };
  }

  /**
   * Τα aggregates του `GET /admin/stats` (T42) **μέσα στη Mongo**: ένα
   * `$facet` με `$group`, όχι κατέβασμα όλων των εγγραφών του παραθύρου για
   * να μετρηθούν στη μνήμη του Node — σε τριάντα μέρες κίνησης η διαφορά
   * είναι τάξεις μεγέθους.
   */
  async countsSince(from: Date): Promise<MessageCounts> {
    const [facet] = await this.model
      .aggregate<CountsFacet>([
        { $match: { receivedTime: { $gte: from } } },
        {
          $facet: {
            total: [{ $count: 'count' }],
            byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            byDecisionPath: [
              { $group: { _id: '$decisionPath', count: { $sum: 1 } } },
            ],
            shadow: [{ $match: { shadowMode: true } }, { $count: 'count' }],
          },
        },
      ])
      .exec();

    return {
      total: facet?.total[0]?.count ?? 0,
      byStatus: bucketsToRecord(facet?.byStatus ?? []),
      byDecisionPath: bucketsToRecord(facet?.byDecisionPath ?? []),
      shadow: facet?.shadow[0]?.count ?? 0,
    };
  }
}

/** Τα φίλτρα ως ένα Mongo query — ό,τι λείπει απλώς δεν περιορίζει. */
function buildListQuery(filter: MessageListFilter): Record<string, unknown> {
  const query: Record<string, unknown> = {};

  if (filter.status !== undefined) {
    query.status = filter.status;
  }

  if (filter.decisionPath !== undefined) {
    query.decisionPath = filter.decisionPath;
  }

  if (filter.reason !== undefined) {
    query.decisionReason = filter.reason;
  }

  if (filter.from !== undefined || filter.to !== undefined) {
    const range: Record<string, Date> = {};
    if (filter.from !== undefined) {
      range.$gte = filter.from;
    }
    if (filter.to !== undefined) {
      range.$lte = filter.to;
    }
    query.receivedTime = range;
  }

  if (filter.q !== undefined && filter.q !== '') {
    const pattern = { $regex: escapeRegex(filter.q), $options: 'i' };
    query.$or = [{ subject: pattern }, { fromAddress: pattern }];
  }

  return query;
}
