import mongoose from 'mongoose';
import { NEEDS_REVIEW_REASONS, SKIP_REASONS } from '@auto-tickets/shared';

import { ProcessedMessageSchema } from './processed-message.schema';

/** Μοναδικό όνομα model ανά αρχείο — αποφεύγει `OverwriteModelError`. */
const TestModel = mongoose.model(
  'ProcessedMessageDecisionReasonProbe',
  ProcessedMessageSchema,
);

function buildDoc(fields: Record<string, unknown> = {}): mongoose.Document {
  return new TestModel({
    zohoMessageId: 'm1',
    folderId: 'f1',
    fromAddress: 'pelatis@example.com',
    subject: 'θέμα',
    receivedTime: new Date('2026-08-06T10:00:00.000Z'),
    status: 'SKIPPED',
    ...fields,
  });
}

/**
 * D37 — ο λόγος της απόφασης γράφεται στη Mongo. Το `decisionReason` είναι
 * **closed enum** (πάνω του πατά το φίλτρο του T99)· το `decisionDetail` είναι
 * ελεύθερος κωδικός διάγνωσης και δεν έχει enum.
 */
describe('processed_messages — decisionReason / decisionDetail (D37)', () => {
  it.each([...SKIP_REASONS, ...NEEDS_REVIEW_REASONS])(
    'δέχεται τον κωδικό %s',
    (reason) => {
      const error = buildDoc({ decisionReason: reason }).validateSync();

      expect(error?.errors?.decisionReason).toBeUndefined();
    },
  );

  it('δέχεται null ως «άγνωστος ή ανύπαρκτος λόγος»', () => {
    const error = buildDoc({ decisionReason: null }).validateSync();

    expect(error?.errors?.decisionReason).toBeUndefined();
  });

  it('απορρίπτει τιμή εκτός του closed enum', () => {
    const error = buildDoc({ decisionReason: 'ΕΠΕΙΔΗ_ΕΤΣΙ' }).validateSync();

    expect(error?.errors?.decisionReason).toBeDefined();
  });

  /**
   * Χωρίς default, όπως το `skippedRuleKey`: τα υπάρχοντα documents δεν
   * αποκτούν πεδίο και η απουσία διαβάζεται ως «άγνωστος λόγος». Κανένα
   * backfill, καμία migration.
   */
  it('δεν προσθέτει τα πεδία σε document που δεν τα δίνει', () => {
    const doc = buildDoc().toObject() as Record<string, unknown>;

    expect(doc).not.toHaveProperty('decisionReason');
    expect(doc).not.toHaveProperty('decisionDetail');
  });

  it('δέχεται ελεύθερο κωδικό διάγνωσης στο decisionDetail — χωρίς enum', () => {
    const error = buildDoc({
      decisionReason: 'LLM_INVALID_OUTPUT',
      decisionDetail: 'schema_miss confidence',
    }).validateSync();

    expect(error?.errors?.decisionDetail).toBeUndefined();
  });
});
