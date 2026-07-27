import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ThreadTicketMapDocument = ThreadTicketMap & Document;

@Schema({
  collection: 'thread_ticket_map',
  timestamps: { createdAt: true, updatedAt: false },
})
export class ThreadTicketMap {
  @Prop({ type: String, required: true })
  zohoThreadId!: string;

  @Prop({ type: String, required: true })
  deskTicketId!: string;

  @Prop({ type: String, default: null })
  contactId!: string | null;

  createdAt?: Date;
}

export const ThreadTicketMapSchema =
  SchemaFactory.createForClass(ThreadTicketMap);

// UNIQUE, sparse:false ← ένα thread ↔ ένα ticket, βάση του rule #3 (D5).
ThreadTicketMapSchema.index(
  { zohoThreadId: 1 },
  { unique: true, sparse: false },
);
