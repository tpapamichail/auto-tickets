import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  OauthToken,
  OauthTokenDocument,
  ZohoService,
} from '../schemas/oauth-token.schema';

export interface StoredToken {
  accessToken: string;
  expiresAt: Date;
}

@Injectable()
export class OAuthTokenRepository {
  constructor(
    @InjectModel(OauthToken.name)
    private readonly model: Model<OauthTokenDocument>,
  ) {}

  async get(service: ZohoService): Promise<StoredToken | null> {
    const doc = await this.model.findOne({ service }).exec();
    if (!doc) {
      return null;
    }
    return { accessToken: doc.accessToken, expiresAt: doc.expiresAt };
  }

  /** Upsert — δύο ανεξάρτητες εγγραφές, μία ανά service (D2). */
  async save(service: ZohoService, token: StoredToken): Promise<void> {
    await this.model
      .updateOne(
        { service },
        {
          $set: {
            accessToken: token.accessToken,
            expiresAt: token.expiresAt,
          },
        },
        { upsert: true },
      )
      .exec();
  }

  /** clear('MAIL') δεν αγγίζει το DESK και αντίστροφα (D2). */
  async clear(service: ZohoService): Promise<void> {
    await this.model.deleteOne({ service }).exec();
  }
}
