import { Injectable } from '@nestjs/common';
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

  async markStatus(zohoMessageId: string, patch: StatusPatch): Promise<void> {
    await this.model.updateOne({ zohoMessageId }, { $set: patch }).exec();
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
