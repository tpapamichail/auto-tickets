import { RuleOutcome } from '../../classification/rules/rule-engine.service';
import {
  DECISION_KINDS,
  Decision,
  NEEDS_REVIEW_REASONS,
  NeedsReviewReason,
} from '../pipeline.types';
import {
  FALLBACK_REASONS,
  decideFromLlm,
  decideFromRule,
  statusFor,
} from './decide.stage';

const CLASSIFICATION = {
  isSupportRequest: true,
  confidence: 0.9,
  reasoning: 'Ο πελάτης αναφέρει πρόβλημα.',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα πρόσβασης',
  summary: 'Δεν μπαίνει στο cPanel.',
  containsCredentials: false,
} as const;

describe('decide — μετάφραση αποτελέσματος κανόνα σε απόφαση', () => {
  it('χαρακτηρίζει THREAD_MATCH την προσθήκη σε υπάρχον ticket', () => {
    const outcome: RuleOutcome = {
      kind: 'APPEND_TO_TICKET',
      deskTicketId: 'ticket-42',
    };

    expect(decideFromRule(outcome)).toEqual({
      decision: outcome,
      decisionPath: 'THREAD_MATCH',
    });
  });

  it('χαρακτηρίζει RULE την απόρριψη από κανόνα', () => {
    const outcome: RuleOutcome = { kind: 'SKIP', reason: 'AUTO_SUBMITTED' };

    expect(decideFromRule(outcome)).toEqual({
      decision: outcome,
      decisionPath: 'RULE',
    });
  });

  it('περνά την απόφαση του κανόνα αυτούσια, χωρίς να την ξαναγράψει', () => {
    const outcome: RuleOutcome = {
      kind: 'SKIP',
      reason: 'BLOCKED_DOMAIN',
      detail: 'promo.example',
    };

    expect(decideFromRule(outcome).decision).toBe(outcome);
  });
});

describe('decide — μετάφραση αποτελέσματος LLM σε απόφαση', () => {
  it('χαρακτηρίζει LLM τη δημιουργία ticket', () => {
    const decision: Decision = {
      kind: 'CREATE_TICKET',
      classification: { ...CLASSIFICATION },
    };

    expect(decideFromLlm(decision)).toEqual({ decision, decisionPath: 'LLM' });
  });

  it('χαρακτηρίζει LLM την απόρριψη ως μη-αίτημα υποστήριξης', () => {
    const decision: Decision = { kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' };

    expect(decideFromLlm(decision).decisionPath).toBe('LLM');
  });

  it('χαρακτηρίζει LLM το χαμηλό confidence — είναι κρίση του μοντέλου', () => {
    const decision: Decision = {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
      detail: 'confidence=0.4',
    };

    expect(decideFromLlm(decision).decisionPath).toBe('LLM');
  });

  /**
   * Ο νέος λόγος της D20 ανήκει στην ίδια κατηγορία με το `LOW_CONFIDENCE`:
   * το μοντέλο απάντησε και δίστασε. Αν μετρούσε ως fallback, η αναφορά δεν
   * θα ξεχώριζε «το LLM δεν δούλεψε» από «το LLM δεν ήξερε ποιο τμήμα».
   */
  it('χαρακτηρίζει LLM το χαμηλό departmentConfidence — είναι κρίση του μοντέλου', () => {
    const decision: Decision = {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_DEPARTMENT_CONFIDENCE',
      detail: 'departmentConfidence=0.4 department=sales',
    };

    expect(decideFromLlm(decision).decisionPath).toBe('LLM');
    expect(FALLBACK_REASONS).not.toContain('LOW_DEPARTMENT_CONFIDENCE');
  });

  it.each<NeedsReviewReason>([
    'LLM_UNAVAILABLE',
    'LLM_ERROR',
    'LLM_INVALID_OUTPUT',
    'CONTENT_UNAVAILABLE',
    'CONTENT_EMPTY',
    'CONTENT_BLOCKED_SENSITIVE',
  ])('χαρακτηρίζει FALLBACK το %s — το μοντέλο δεν έκρινε ποτέ', (reason) => {
    const decision: Decision = { kind: 'NEEDS_REVIEW', reason };

    expect(decideFromLlm(decision).decisionPath).toBe('FALLBACK');
  });

  it('κρατά κάθε λόγο fallback μέσα στο closed enum των λόγων review', () => {
    for (const reason of FALLBACK_REASONS) {
      expect(NEEDS_REVIEW_REASONS).toContain(reason);
    }
  });
});

describe('decide — αντιστοίχιση απόφασης σε status του processed_messages', () => {
  it.each([
    ['CREATE_TICKET', 'TICKETED'],
    ['APPEND_TO_TICKET', 'APPENDED'],
    ['NEEDS_REVIEW', 'NEEDS_REVIEW'],
    ['SKIP', 'SKIPPED'],
  ] as const)('αντιστοιχεί το %s σε %s', (kind, status) => {
    expect(statusFor(kind)).toBe(status);
  });

  it('καλύπτει κάθε τιμή του DecisionKind — κανένα kind χωρίς status', () => {
    for (const kind of DECISION_KINDS) {
      expect(typeof statusFor(kind)).toBe('string');
      expect(statusFor(kind)).not.toBe('FAILED');
      expect(statusFor(kind)).not.toBe('CLAIMED');
    }
  });
});
