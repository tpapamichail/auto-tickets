import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  ClassificationResult,
  DecisionPath,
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
}
