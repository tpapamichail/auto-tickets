import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { ClassificationAudit } from '../schemas/classification-audit.schema';

export interface AuditRecord {
  zohoMessageId: string;
  redactedInput: string;
  /** Κενό όταν δεν υπήρξε ποτέ απάντηση (breaker ανοιχτό, timeout, σφάλμα). */
  rawResponse: string;
  /** `null` όταν η απάντηση δεν πέρασε το `ClassificationSchema` ή δεν ήρθε ποτέ. */
  parsedResult: Record<string, unknown> | null;
  /** Κενό όταν δεν έγινε κλήση — δεν υπάρχει μοντέλο να αναφερθεί. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  promptVersion: string;
}

/**
 * Append-only. Δεν εκθέτει καμία μέθοδο update/delete πάνω σε υπάρχουσα
 * εγγραφή — μόνο δημιουργία νέας.
 */
@Injectable()
export class ClassificationAuditRepository {
  constructor(
    @InjectModel(ClassificationAudit.name)
    private readonly model: Model<ClassificationAudit>,
  ) {}

  /**
   * `Model<ClassificationAudit>` (χωρίς `& Document`) εδώ επίτηδες: το
   * σχήμα έχει πεδίο `model` (όνομα LLM μοντέλου) που συγκρούεται με τη
   * μέθοδο `Document.prototype.model` — με `ClassificationAuditDocument`
   * το `create()` απορρίπτει το `AuditRecord` ως ασύμβατο τύπο.
   */
  async append(record: AuditRecord): Promise<void> {
    await this.model.create(record);
  }
}
