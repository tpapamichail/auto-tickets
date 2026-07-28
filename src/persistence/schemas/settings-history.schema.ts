import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';

export type SettingsHistoryDocument = SettingsHistory & Document;

/** Μία μεταβολή πεδίου: μόνο ό,τι όντως άλλαξε, ποτέ ολόκληρο snapshot. */
export interface SettingsChange {
  key: string;
  from: unknown;
  to: unknown;
}

/**
 * Append-only ιστορικό αλλαγών των λειτουργικών ρυθμίσεων (D17, T27). Μία
 * εγγραφή ανά αποθήκευση που όντως άλλαξε κάτι — ένα `save` χωρίς πραγματική
 * αλλαγή δεν αφήνει εγγραφή εδώ (δες `settings.repository.ts`).
 */
@Schema({ collection: 'settings_history', timestamps: false })
export class SettingsHistory {
  @Prop({ type: Number, required: true })
  version!: number;

  @Prop({ type: [SchemaTypes.Mixed], required: true })
  changes!: SettingsChange[];

  @Prop({ type: Date, required: true })
  changedAt!: Date;

  @Prop({ type: String, required: true })
  changedBy!: string;
}

export const SettingsHistorySchema =
  SchemaFactory.createForClass(SettingsHistory);

// UNIQUE στο version ← καμία εγγραφή ιστορικού δεν γράφεται δύο φορές για το
// ίδιο version. Είναι το θεμέλιο της ατομικότητας χωρίς transactions: το
// history γράφεται πρώτο, και το unique index εγγυάται ότι δύο ταυτόχρονες
// απόπειρες με το ίδιο νέο version δεν μπορούν και οι δύο να πετύχουν.
SettingsHistorySchema.index({ version: 1 }, { unique: true, sparse: false });

// Φθίνον index στο changedAt — λίστα ιστορικού πιο πρόσφατα πρώτα.
SettingsHistorySchema.index({ changedAt: -1 });
