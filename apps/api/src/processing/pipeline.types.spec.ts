import mongoose from 'mongoose';
import {
  ProcessedMessageSchema,
  DecisionPath as PersistedDecisionPath,
} from '../persistence/schemas/processed-message.schema';
import { RedactionHit } from '../common/text/redactor';
import type { SettingsSnapshot } from '../config/settings.types';
import {
  DECISION_PATHS,
  DecisionPath,
  Decision,
  MailMessageSummary,
  NEEDS_REVIEW_REASONS,
  NeedsReviewReason,
  PipelineContext,
  SKIP_REASONS,
  SkipReason,
  ClassificationResult,
} from './pipeline.types';

/** Μοναδικό όνομα model ανά αρχείο — αποφεύγει `OverwriteModelError`. */
const TestModel = mongoose.model(
  'ProcessedMessageDecisionPathProbe',
  ProcessedMessageSchema,
);

function buildSummary(): MailMessageSummary {
  return {
    messageId: '1234567890',
    folderId: 'folder-1',
    fromAddress: 'pelatis@example.com',
    subject: 'Πρόβλημα με το hosting',
    receivedTime: new Date('2026-07-27T10:00:00.000Z'),
  };
}

function buildDoc(decisionPath: unknown): mongoose.Document {
  return new TestModel({
    zohoMessageId: 'm1',
    zohoThreadId: 't1',
    folderId: 'f1',
    fromAddress: 'pelatis@example.com',
    subject: 'θέμα',
    receivedTime: new Date(),
    status: 'CLASSIFIED',
    decisionPath,
  });
}

describe('DecisionPath', () => {
  it('έχει ακριβώς τις τιμές που δέχεται το enum του processed_messages', () => {
    const persistedEnum = (
      ProcessedMessageSchema.path('decisionPath') as unknown as {
        options: { enum: readonly (string | null)[] };
      }
    ).options.enum;

    const persistedNonNull = persistedEnum.filter(
      (value): value is string => value !== null,
    );

    expect([...DECISION_PATHS].sort()).toEqual([...persistedNonNull].sort());
  });

  it('κάθε τιμή του DECISION_PATHS περνά το validation της Mongo', () => {
    for (const path of DECISION_PATHS) {
      const error = buildDoc(path).validateSync();
      expect(error?.errors?.decisionPath).toBeUndefined();
    }
  });

  it('τιμή εκτός DECISION_PATHS απορρίπτεται από τη Mongo', () => {
    const error = buildDoc('MAGIC').validateSync();
    expect(error?.errors?.decisionPath).toBeDefined();
  });

  it('ο τύπος της pipeline είναι ο τύπος της Mongo χωρίς το null', () => {
    // Compile-time: κάθε DecisionPath της pipeline είναι έγκυρος για το Mongo…
    const persisted: PersistedDecisionPath = 'RULE' satisfies DecisionPath;
    // …και το null είναι το μόνο επιπλέον που δέχεται η Mongo.
    const onlyExtra: PersistedDecisionPath = null;

    expect(persisted).toBe('RULE');
    expect(onlyExtra).toBeNull();
  });
});

describe('Decision', () => {
  it('καλύπτει και τις τέσσερις ενέργειες με closed enum στους λόγους', () => {
    const classification: ClassificationResult = {
      isSupportRequest: true,
      confidence: 0.92,
      reasoning: 'ζητά βοήθεια για μεταφορά site',
      category: 'hosting',
      priority: 'Medium',
      suggestedSubject: 'Μεταφορά site',
      summary: 'Ο πελάτης ζητά μεταφορά site.',
      containsCredentials: false,
    };

    const decisions: Decision[] = [
      { kind: 'CREATE_TICKET', classification },
      { kind: 'APPEND_TO_TICKET', deskTicketId: '1320663000000123456' },
      { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' },
      { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' },
    ];

    expect(decisions.map((decision) => decision.kind)).toEqual([
      'CREATE_TICKET',
      'APPEND_TO_TICKET',
      'NEEDS_REVIEW',
      'SKIP',
    ]);
  });

  it('δέχεται προαιρετική διάγνωση δίπλα στον κωδικό λόγου', () => {
    const decision: Decision = {
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
      detail: 'confidence: expected number, received string',
    };

    expect(decision).toMatchObject({ reason: 'LLM_INVALID_OUTPUT' });
  });

  /**
   * D28: το κλειδί του κανόνα τακτοποίησης ταξιδεύει πάνω στην απόφαση SKIP.
   * Είναι **προαιρετικό** — χωρίς κανόνες η απόφαση μένει ακριβώς ό,τι ήταν —
   * και δεν προστίθεται νέος `SkipReason`: ο λόγος μένει `NOT_SUPPORT_REQUEST`.
   */
  it('δέχεται προαιρετικό κλειδί κανόνα τακτοποίησης πάνω στο SKIP (D28)', () => {
    const withRule: Decision = {
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
      skippedRuleKey: 'ads',
    };
    const withoutRule: Decision = {
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
    };

    expect(withRule).toMatchObject({ skippedRuleKey: 'ads' });
    expect(withoutRule).not.toHaveProperty('skippedRuleKey');
    expect(SKIP_REASONS).not.toContain('SKIPPED_RULE');
  });

  it('απορρίπτει λόγο εκτός του closed enum', () => {
    const skip: Decision = {
      kind: 'SKIP',
      // @ts-expect-error — ελεύθερο string δεν επιτρέπεται ως reason
      reason: 'επειδή μου άρεσε',
    };
    const review: Decision = {
      kind: 'NEEDS_REVIEW',
      // @ts-expect-error — ελεύθερο string δεν επιτρέπεται ως reason
      reason: 'κάτι πήγε στραβά',
    };

    expect(skip.kind).toBe('SKIP');
    expect(review.kind).toBe('NEEDS_REVIEW');
  });

  it('εκθέτει τους λόγους και ως runtime λίστες, χωρίς διπλοεγγραφές', () => {
    const skipReasons: readonly SkipReason[] = SKIP_REASONS;
    const reviewReasons: readonly NeedsReviewReason[] = NEEDS_REVIEW_REASONS;

    expect(new Set(skipReasons).size).toBe(skipReasons.length);
    expect(new Set(reviewReasons).size).toBe(reviewReasons.length);
    expect(skipReasons.length).toBeGreaterThan(0);
    expect(reviewReasons.length).toBeGreaterThan(0);
  });
});

/** Ελάχιστο, έγκυρο snapshot — μόνο ό,τι χρειάζεται αυτό το test file. */
function buildSettings(): SettingsSnapshot {
  return { version: 1 } as unknown as SettingsSnapshot;
}

describe('PipelineContext', () => {
  it('ξεκινά με μόνο το id, το summary και το settings (D17, T30) — όλα τα υπόλοιπα προαιρετικά', () => {
    const context: PipelineContext = {
      zohoMessageId: '1234567890',
      summary: buildSummary(),
      settings: buildSettings(),
    };

    expect(context.bodyText).toBeUndefined();
    expect(context.decision).toBeUndefined();
    expect(context.decisionPath).toBeUndefined();
  });

  it('γεμίζει σταδιακά από τα stages χωρίς αλλαγή τύπου', () => {
    const hits: RedactionHit[] = [{ type: 'password', index: 10, length: 8 }];

    const context: PipelineContext = {
      zohoMessageId: '1234567890',
      summary: buildSummary(),
      settings: buildSettings(),
      rawHeaders: { 'auto-submitted': 'auto-replied' },
      bodyText: 'πλήρες κείμενο με κωδικό: hunter22',
      redactedText: 'πλήρες κείμενο με [REDACTED]',
      redactionHits: hits,
      decision: { kind: 'SKIP', reason: 'AUTO_SUBMITTED' },
      decisionPath: 'RULE',
    };

    expect(context.redactionHits).toHaveLength(1);
    expect(context.decisionPath).toBe('RULE');
  });
});

describe('MailMessageSummary', () => {
  it('φέρει τα πεδία που χρειάζεται η pipeline για claim και ticket', () => {
    const summary = buildSummary();

    expect(Object.keys(summary).sort()).toEqual(
      [
        'folderId',
        'fromAddress',
        'messageId',
        'receivedTime',
        'subject',
      ].sort(),
    );
    expect(summary.receivedTime).toBeInstanceOf(Date);
  });

  it('δεν επιτρέπει να λείπει υποχρεωτικό πεδίο', () => {
    // @ts-expect-error — λείπει το receivedTime
    const incomplete: MailMessageSummary = {
      messageId: '1',
      folderId: 'f',
      fromAddress: 'a@b.gr',
      subject: 's',
    };

    expect(incomplete.messageId).toBe('1');
  });
});
