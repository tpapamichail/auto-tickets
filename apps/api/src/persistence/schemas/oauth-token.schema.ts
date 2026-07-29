import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ZohoService = 'MAIL' | 'DESK';

export type OauthTokenDocument = OauthToken & Document;

/**
 * Δύο εγγραφές — μία ανά service (D2). Δύο ξεχωριστά refresh tokens σε env,
 * μόνο τα access tokens (κρυπτογραφημένα) αποθηκεύονται στη Mongo.
 */
@Schema({
  collection: 'oauth_tokens',
  timestamps: { createdAt: false, updatedAt: true },
})
export class OauthToken {
  @Prop({ type: String, required: true, enum: ['MAIL', 'DESK'] })
  service!: ZohoService;

  @Prop({ type: String, required: true })
  accessToken!: string; // κρυπτογραφημένο, δες common/crypto/token-cipher.ts (T07)

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  updatedAt?: Date;
}

export const OauthTokenSchema = SchemaFactory.createForClass(OauthToken);

// UNIQUE, sparse:false ← ένα access token ανά service (D2).
OauthTokenSchema.index({ service: 1 }, { unique: true, sparse: false });
