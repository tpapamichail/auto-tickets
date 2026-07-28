import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  ThreadTicketMap,
  ThreadTicketMapDocument,
} from '../schemas/thread-ticket-map.schema';

const MONGO_DUPLICATE_KEY_ERROR_CODE = 11000;

export interface UpsertThreadTicketMapInput {
  zohoThreadId: string;
  deskTicketId: string;
  contactId?: string | null;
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
export class ThreadTicketMapRepository {
  constructor(
    @InjectModel(ThreadTicketMap.name)
    private readonly model: Model<ThreadTicketMapDocument>,
  ) {}

  async findByThreadId(threadId: string): Promise<ThreadTicketMap | null> {
    return this.model.findOne({ zohoThreadId: threadId }).exec();
  }

  /** Ανεκτικό σε duplicate key error (race μεταξύ δύο ταυτόχρονων γραφών). */
  async upsert(input: UpsertThreadTicketMapInput): Promise<void> {
    try {
      await this.model.updateOne(
        { zohoThreadId: input.zohoThreadId },
        {
          $setOnInsert: {
            deskTicketId: input.deskTicketId,
            contactId: input.contactId ?? null,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
    }
  }
}
