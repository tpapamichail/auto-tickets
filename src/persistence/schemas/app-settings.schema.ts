import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';

export type AppSettingsDocument = AppSettings & Document;

/** Σταθερό literal — single-tenant (D17): ένα μόνο έγγραφο ρυθμίσεων ποτέ. */
export const APP_SETTINGS_SINGLETON_ID = 'singleton';

/**
 * Singleton document με τις λειτουργικές ρυθμίσεις (D17, T27).
 *
 * Το `_id` είναι σταθερό literal (`APP_SETTINGS_SINGLETON_ID`) ώστε το
 * `findOneAndUpdate` με `upsert` να είναι ατομικό και να μην μπορούν ποτέ να
 * υπάρξουν δύο έγγραφα ρυθμίσεων.
 *
 * Το `values` είναι **partial**: αποθηκεύονται μόνο οι ρυθμίσεις που έχουν
 * οριστεί ρητά. Ό,τι λείπει το καλύπτει η αλυσίδα env → default (T28). Ποτέ
 * δεν γράφεται εδώ ολόκληρο το default object — αλλιώς μια μελλοντική αλλαγή
 * default δεν θα έφτανε ποτέ σε καμία υπάρχουσα εγκατάσταση.
 *
 * Κανένα secret δεν περνά από εδώ — δεν είναι στη βάση εξ ορισμού (D17).
 */
@Schema({ collection: 'app_settings', timestamps: false })
export class AppSettings {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ type: SchemaTypes.Mixed, required: true, default: {} })
  values!: Record<string, unknown>;

  @Prop({ type: Number, required: true })
  version!: number;

  @Prop({ type: Date, required: true })
  updatedAt!: Date;

  @Prop({ type: String, required: true })
  updatedBy!: string;
}

export const AppSettingsSchema = SchemaFactory.createForClass(AppSettings);
