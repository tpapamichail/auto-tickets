import type {
  ClassificationAuditView,
  ClassificationResult,
  DecisionReason,
  ProcessedMessageDetail,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';
import {
  NEEDS_REVIEW_REASONS,
  PROCESSED_MESSAGE_STATUSES,
  SKIP_REASONS,
} from '@auto-tickets/shared';
import { describe, expect, it } from 'vitest';

import {
  decisionPathLabel,
  decisionReasonLabel,
  deskTicketMissingReason,
  destinationFolder,
  explainDecision,
  parseLastError,
  showsDeskWritesDisabledBadge,
  statusMeta,
} from './triage-display';

const THRESHOLDS = {
  llmSupportConfidenceThreshold: 0.7,
  llmNotSupportConfidenceThreshold: 0.8,
  llmDepartmentConfidenceThreshold: 0.6,
};

function classification(
  overrides: Partial<ClassificationResult> = {},
): ClassificationResult {
  return {
    isSupportRequest: true,
    confidence: 0.92,
    reasoning: 'Ο αποστολέας περιγράφει σφάλμα στο hosting.',
    category: 'hosting',
    priority: 'Normal',
    suggestedSubject: 'Πρόβλημα φιλοξενίας',
    summary: 'Το site δεν φορτώνει από το πρωί.',
    containsCredentials: false,
    ...overrides,
  };
}

function audit(
  overrides: Partial<ClassificationAuditView> = {},
): ClassificationAuditView {
  return {
    zohoMessageId: 'msg-1',
    redactedInput: 'Καλησπέρα, το site δεν ανοίγει.',
    sentPrompt:
      'Αποστολέας: pelatis@example.com\nΘέμα: Πρόβλημα\n\nΚαλησπέρα, το site δεν ανοίγει.',
    rawResponse: '{}',
    parsedResult: classification() as unknown as Record<string, unknown>,
    model: 'openai/gpt-4o-mini',
    inputTokens: 1200,
    outputTokens: 180,
    latencyMs: 1450,
    promptVersion: 'v3',
    settingsVersion: 7,
    createdAt: '2026-07-29T09:00:05.000Z',
    ...overrides,
  };
}

function message(
  overrides: Partial<ProcessedMessageDetail> = {},
): ProcessedMessageDetail {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: null,
    folderId: 'folder-1',
    fromAddress: 'pelatis@example.com',
    subject: 'Δεν ανοίγει το site',
    receivedTime: '2026-07-29T09:00:00.000Z',
    status: 'TICKETED',
    decisionPath: 'LLM',
    deskTicketId: '1234',
    attempts: 1,
    shadowMode: false,
    // D29 — τα fixtures τρέχουν στην πλήρη λειτουργία· η δοκιμαστική
    // δηλώνεται ρητά όπου κάποιο test τη χρειάζεται.
    deskWritesEnabled: true,
    skippedRuleKey: null,
    // D37 — το wire κουβαλά πάντα τα δύο πεδία· «άγνωστος λόγος» είναι null.
    decisionReason: null,
    decisionDetail: null,
    decision: classification(),
    createdAt: null,
    updatedAt: null,
    lastError: null,
    audits: [],
    // D33 — το ίχνος ενεργειών χειριστή· κενό όσο κανείς δεν έχει ενεργήσει.
    operatorActions: [],
    ...overrides,
  };
}

describe('statusMeta', () => {
  it('δίνει ετικέτα, χρώμα και εικονίδιο για κάθε status του συμβολαίου', () => {
    for (const status of PROCESSED_MESSAGE_STATUSES) {
      const meta = statusMeta(status);

      expect(meta.label).not.toBe('');
      expect(meta.icon).not.toBe('');
    }
  });

  it('ξεχωρίζει οπτικά την ανθρώπινη κρίση από την αποτυχία — δεν είναι το ίδιο πράγμα', () => {
    expect(statusMeta('NEEDS_REVIEW').color).toBe('warning');
    expect(statusMeta('FAILED').color).toBe('error');
    expect(statusMeta('TICKETED').color).toBe('success');
  });

  it('δεν αφήνει άγνωστο status χωρίς ετικέτα', () => {
    const meta = statusMeta('ΚΑΤΙ_ΑΛΛΟ' as ProcessedMessageStatus);

    expect(meta.label).toBe('ΚΑΤΙ_ΑΛΛΟ');
    expect(meta.color).toBe('neutral');
  });
});

describe('decisionPathLabel', () => {
  it('εξηγεί ποιος έκρινε, με ανθρώπινα λόγια', () => {
    expect(decisionPathLabel('RULE')).toContain('κανόν');
    expect(decisionPathLabel('LLM')).toContain('μοντέλο');
    expect(decisionPathLabel('THREAD_MATCH')).toContain('νήμα');
    expect(decisionPathLabel('FALLBACK')).toContain('fallback');
  });

  it('λέει ρητά ότι δεν έχει ληφθεί απόφαση όταν λείπει το μονοπάτι', () => {
    expect(decisionPathLabel(null)).not.toBe('');
  });
});

describe('decisionReasonLabel (D37)', () => {
  it('κάθε κωδικός των δύο enum έχει δική του ελληνική ετικέτα — κανένας ξεχασμένος', () => {
    for (const reason of [...SKIP_REASONS, ...NEEDS_REVIEW_REASONS]) {
      const label = decisionReasonLabel(reason);

      expect(label).not.toBe('');
      // Ίση με τον κωδικό σημαίνει «έπεσε στο fallback»: νέος κωδικός στο api
      // πρέπει να σπάει εδώ, όχι να περνά σιωπηλά ως ωμό enum στην οθόνη.
      expect(label).not.toBe(reason);
    }
  });

  it('ονομάζει με ανθρώπινα λόγια τους λόγους που βλέπει πιο συχνά ο χειριστής', () => {
    expect(decisionReasonLabel('AUTO_SUBMITTED')).toContain('Αυτόματο');
    expect(decisionReasonLabel('LOW_CONFIDENCE')).toContain('βεβαιότητα');
    expect(decisionReasonLabel('CONTAINS_CREDENTIALS')).toContain(
      'διαπιστευτήρια',
    );
  });

  it('χωρίς λόγο δείχνει παύλα — τα μηνύματα πριν το D37 δεν έχουν πεδίο', () => {
    expect(decisionReasonLabel(null)).toBe('—');
  });

  it('άγνωστος κωδικός επιστρέφεται αυτούσιος — το UI δεν εξαφανίζει πληροφορία', () => {
    expect(
      decisionReasonLabel('SOMETHING_NEW' as unknown as DecisionReason),
    ).toBe('SOMETHING_NEW');
  });
});

describe('destinationFolder (D16)', () => {
  it('κάθε τελική έκβαση έχει τον φάκελό της', () => {
    expect(destinationFolder('TICKETED')).toBe('/Ticketed');
    expect(destinationFolder('APPENDED')).toBe('/Ticketed');
    expect(destinationFolder('SKIPPED')).toBe('/Skipped');
    expect(destinationFolder('NEEDS_REVIEW')).toBe('/Review');
  });

  it('όσο δεν υπάρχει έκβαση, το email δεν έχει μετακινηθεί πουθενά', () => {
    expect(destinationFolder('CLAIMED')).toBeNull();
    expect(destinationFolder('CLASSIFIED')).toBeNull();
    expect(destinationFolder('FAILED')).toBeNull();
  });
});

describe('showsDeskWritesDisabledBadge (D29, T70)', () => {
  it('εμφανίζεται όταν έτρεξε κανονικά αλλά οι εγγραφές Desk ήταν κλειστές', () => {
    expect(showsDeskWritesDisabledBadge('TICKETED', false, false)).toBe(true);
  });

  it('ισχύει και για APPEND — το ίδιο guard καλύπτει και τα δύο μονοπάτια', () => {
    expect(showsDeskWritesDisabledBadge('APPENDED', false, false)).toBe(true);
  });

  it('ποτέ μαζί με shadow mode — εκεί δεν έγινε τίποτα προς τα έξω', () => {
    expect(showsDeskWritesDisabledBadge('TICKETED', true, false)).toBe(false);
  });

  it('δεν εμφανίζεται όταν οι εγγραφές Desk ήταν ενεργές (regression guard)', () => {
    expect(showsDeskWritesDisabledBadge('TICKETED', false, true)).toBe(false);
  });

  it('απόν πεδίο (ιστορικό μήνυμα πριν το T69) δεν αλλάζει την εμφάνιση', () => {
    expect(showsDeskWritesDisabledBadge('TICKETED', false, undefined)).toBe(
      false,
    );
  });

  it('δεν εμφανίζεται σε εκβάσεις που ποτέ δεν περνούν από το Desk', () => {
    expect(showsDeskWritesDisabledBadge('SKIPPED', false, false)).toBe(false);
    expect(showsDeskWritesDisabledBadge('NEEDS_REVIEW', false, false)).toBe(
      false,
    );
  });
});

describe('deskTicketMissingReason (D29, T70)', () => {
  it('εξηγεί το κενό deskTicketId όταν οι εγγραφές Desk ήταν κλειστές', () => {
    expect(deskTicketMissingReason('TICKETED', null, false, false)).toContain(
      'απενεργοποιημένες',
    );
  });

  it('δεν λέει τίποτα όταν υπάρχει ήδη deskTicketId', () => {
    expect(deskTicketMissingReason('TICKETED', '1234', false, false)).toBeNull();
  });

  it('δεν αποδίδει τον λόγο στο Desk όταν πρόκειται για shadow mode', () => {
    expect(deskTicketMissingReason('TICKETED', null, true, false)).toBeNull();
  });

  it('δεν λέει τίποτα σε SKIPPED — εκεί δεν αναμενόταν ποτέ ticket', () => {
    expect(deskTicketMissingReason('SKIPPED', null, false, false)).toBeNull();
  });
});

describe('parseLastError', () => {
  it('χωρίζει το στάδιο από την αιτία — έτσι το γράφει η pipeline', () => {
    expect(parseLastError('llm:HTTP 502 από το OpenRouter')).toEqual({
      stage: 'llm',
      detail: 'HTTP 502 από το OpenRouter',
    });
  });

  it('κρατά ολόκληρο το κείμενο όταν δεν έχει τη μορφή "στάδιο:αιτία"', () => {
    const raw = 'claim-reaper: υπέρβαση ορίου προσπαθειών (4 > 3)';

    expect(parseLastError(raw)?.detail).toBe(raw);
  });

  it('κενό σφάλμα δεν είναι σφάλμα', () => {
    expect(parseLastError(null)).toBeNull();
    expect(parseLastError('')).toBeNull();
  });
});

describe('explainDecision — TICKETED', () => {
  it('λέει ότι έγινε ticket και δεν ψάχνει λόγο', () => {
    const explanation = explainDecision(message(), THRESHOLDS);

    expect(explanation.tone).toBe('success');
    expect(explanation.headline).toContain('ticket');
    expect(explanation.reason).toBeNull();
  });

  it('δείχνει την ταξινόμηση από την ίδια την απόφαση', () => {
    const explanation = explainDecision(message(), THRESHOLDS);

    expect(explanation.classificationSource).toBe('decision');
    expect(explanation.classification?.category).toBe('hosting');
  });

  it('συγκρίνει την εμπιστοσύνη με το κατώφλι που ίσχυε', () => {
    const explanation = explainDecision(message(), THRESHOLDS);
    const reading = explanation.confidences[0];

    expect(reading?.value).toBe(0.92);
    expect(reading?.threshold).toBe(0.7);
    expect(reading?.meetsThreshold).toBe(true);
  });

  it('δείχνει και την εμπιστοσύνη τμήματος όταν υπάρχει αντιστοίχιση τμημάτων', () => {
    const explanation = explainDecision(
      message({
        decision: classification({
          department: 'support',
          departmentConfidence: 0.55,
        }),
      }),
      THRESHOLDS,
    );

    const department = explanation.confidences[1];
    expect(department?.threshold).toBe(0.6);
    expect(department?.meetsThreshold).toBe(false);
  });

  it('χωρίς φορτωμένες ρυθμίσεις δείχνει την εμπιστοσύνη χωρίς να εφευρίσκει κατώφλι', () => {
    const explanation = explainDecision(message(), {});

    expect(explanation.confidences[0]?.threshold).toBeNull();
    expect(explanation.confidences[0]?.meetsThreshold).toBeNull();
  });
});

describe('explainDecision — SKIPPED', () => {
  it('όταν έκοψε κανόνας, το λέει — δεν ρωτήθηκε καθόλου το μοντέλο', () => {
    const explanation = explainDecision(
      message({ status: 'SKIPPED', decisionPath: 'RULE', decision: null }),
      THRESHOLDS,
    );

    expect(explanation.tone).toBe('neutral');
    expect(explanation.reason).toContain('κανόν');
  });

  it('όταν έκρινε το μοντέλο, ο λόγος έρχεται από το audit — το decision δεν αποθηκεύεται στα SKIP', () => {
    const explanation = explainDecision(
      message({
        status: 'SKIPPED',
        decisionPath: 'LLM',
        decision: null,
        audits: [
          audit({
            parsedResult: classification({
              isSupportRequest: false,
              confidence: 0.95,
              reasoning: 'Διαφημιστικό μήνυμα.',
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.classificationSource).toBe('audit');
    expect(explanation.reason).toContain('υποστήριξης');
    expect(explanation.classification?.reasoning).toBe('Διαφημιστικό μήνυμα.');
  });

  it('συγκρίνει με το κατώφλι της απόρριψης, όχι της αποδοχής', () => {
    const explanation = explainDecision(
      message({
        status: 'SKIPPED',
        decisionPath: 'LLM',
        decision: null,
        audits: [
          audit({
            parsedResult: classification({
              isSupportRequest: false,
              confidence: 0.95,
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.confidences[0]?.threshold).toBe(0.8);
  });
});

describe('explainDecision — NEEDS_REVIEW', () => {
  it('ο λόγος υπάρχει πάντα, ακόμη κι όταν το api δεν αποθηκεύει κωδικό', () => {
    const explanation = explainDecision(
      message({ status: 'NEEDS_REVIEW', decision: null }),
      THRESHOLDS,
    );

    expect(explanation.tone).toBe('warning');
    expect(explanation.reason).not.toBeNull();
    expect(explanation.reason).not.toBe('');
  });

  it('χαμηλή εμπιστοσύνη ονομάζεται με τους αριθμούς της', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        decision: null,
        audits: [
          audit({
            parsedResult: classification({
              confidence: 0.42,
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.reason).toContain('42%');
    expect(explanation.reason).toContain('70%');
  });

  it('χαμηλή εμπιστοσύνη τμήματος είναι διαφορετικός λόγος από χαμηλή ταξινόμηση (D20)', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        decision: null,
        audits: [
          audit({
            parsedResult: classification({
              confidence: 0.95,
              department: 'support',
              departmentConfidence: 0.3,
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.reason).toContain('τμήμα');
    expect(explanation.reason).toContain('30%');
  });

  it('διαπιστευτήρια στο μήνυμα είναι ο λόγος, όχι η εμπιστοσύνη', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        decision: null,
        audits: [
          audit({
            parsedResult: classification({
              containsCredentials: true,
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.reason).toContain('διαπιστευτήρια');
  });

  it('σφάλμα σταδίου προηγείται κάθε άλλης εξήγησης — εκεί κόλλησε', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decisionPath: 'FALLBACK',
        decision: null,
        lastError: 'llm:HTTP 502',
        audits: [audit()],
      }),
      THRESHOLDS,
    );

    expect(explanation.reason).toContain('llm');
    expect(explanation.reason).toContain('502');
  });

  it('χωρίς audit και χωρίς σφάλμα λέει ότι το μοντέλο δεν άφησε ταξινόμηση', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decisionPath: 'FALLBACK',
        decision: null,
        audits: [],
      }),
      THRESHOLDS,
    );

    expect(explanation.classification).toBeNull();
    expect(explanation.reason).toContain('ταξινόμηση');
  });

  it('παίρνει τη νεότερη εγγραφή audit — η λίστα έρχεται νεότερη πρώτη', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decision: null,
        audits: [
          audit({
            createdAt: '2026-07-29T10:00:00.000Z',
            parsedResult: classification({
              summary: 'δεύτερη προσπάθεια',
            }) as unknown as Record<string, unknown>,
          }),
          audit({
            createdAt: '2026-07-29T09:00:00.000Z',
            parsedResult: classification({
              summary: 'πρώτη προσπάθεια',
            }) as unknown as Record<string, unknown>,
          }),
        ],
      }),
      THRESHOLDS,
    );

    expect(explanation.classification?.summary).toBe('δεύτερη προσπάθεια');
  });

  it('αγνοεί audit που δεν κουβαλά αξιοποιήσιμη ταξινόμηση', () => {
    const explanation = explainDecision(
      message({
        status: 'NEEDS_REVIEW',
        decision: null,
        audits: [audit({ parsedResult: null })],
      }),
      THRESHOLDS,
    );

    expect(explanation.classification).toBeNull();
  });
});

describe('explainDecision — οι υπόλοιπες εκβάσεις', () => {
  it('το APPENDED λέει ότι μπήκε σε υπάρχον ticket', () => {
    const explanation = explainDecision(
      message({
        status: 'APPENDED',
        decisionPath: 'THREAD_MATCH',
        decision: null,
      }),
      THRESHOLDS,
    );

    expect(explanation.tone).toBe('success');
    expect(explanation.headline).toContain('ticket');
  });

  it('το FAILED είναι σφάλμα και δείχνει πού κόλλησε', () => {
    const explanation = explainDecision(
      message({
        status: 'FAILED',
        decision: null,
        lastError: 'claim-reaper: υπέρβαση ορίου προσπαθειών (4 > 3)',
      }),
      THRESHOLDS,
    );

    expect(explanation.tone).toBe('error');
    expect(explanation.reason).toContain('υπέρβαση ορίου');
  });

  it('το CLAIMED δεν είναι έκβαση — δεν προσποιείται απόφαση', () => {
    const explanation = explainDecision(
      message({ status: 'CLAIMED', decisionPath: null, decision: null }),
      THRESHOLDS,
    );

    expect(explanation.tone).toBe('neutral');
    expect(explanation.classification).toBeNull();
  });
});
