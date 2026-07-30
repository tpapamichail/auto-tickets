import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import type { SettingsChangeEntry } from '@auto-tickets/shared';

export type SettingsHistoryDocument = SettingsHistory & Document;

/**
 * Μία μεταβολή πεδίου: μόνο ό,τι όντως άλλαξε, ποτέ ολόκληρο snapshot.
 *
 * Το `from` είναι η **επιλυμένη** προηγούμενη τιμή (db → env → default, D17),
 * όχι απαραίτητα η αποθηκευμένη: όταν το κλειδί λείπει ακόμη από τη βάση
 * (κάθε ρύθμιση περνά από αυτό ακριβώς μία φορά), δεν υπάρχει αποθηκευμένη
 * τιμή να μπει, οπότε το `from` παίρνει ό,τι ίσχυε πραγματικά πριν το γράψιμο
 * (το env ή το default). Το `fromSource` λέει από πού ήρθε — το UI δείχνει
 * «50 (από .env) → 25» αντί για «→ 25» χωρίς αφετηρία (T35).
 *
 * Όταν το κλειδί **υπάρχει** ήδη στη βάση, η αποθηκευμένη τιμή είναι η
 * επιλυμένη (η βάση κερδίζει, D17) — `from` είναι η αποθηκευμένη τιμή και
 * `fromSource` είναι πάντα `'db'`.
 *
 * Προσοχή: αυτό αφορά **μόνο** τι γράφεται ως `from` εδώ. Η απόφαση «γράφεται
 * ή όχι» παραμένει βασισμένη στην **αποθηκευμένη** τιμή, ποτέ στην επιλυμένη
 * (δες `settings.repository.ts#diffChanges`) — αλλιώς ένα PUT που θέτει ρητά
 * την τιμή που ήδη δίνει το `.env` δεν θα γραφόταν ποτέ, και ο χρήστης δεν θα
 * μπορούσε να την κλειδώσει στη βάση.
 *
 * Ο τύπος είναι το `SettingsChangeEntry` του `@auto-tickets/shared` (T41): η ίδια
 * εγγραφή φεύγει αυτούσια στο `GET /admin/settings/history`.
 */
export type SettingsChange = SettingsChangeEntry;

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
