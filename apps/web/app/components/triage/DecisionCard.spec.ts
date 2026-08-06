import type {
  ClassificationAuditView,
  ClassificationResult,
  ProcessedMessageDetail,
} from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import DecisionCard from './DecisionCard.vue';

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
  parsedResult: ClassificationResult | null,
): ClassificationAuditView {
  return {
    zohoMessageId: 'msg-1',
    redactedInput: 'Καλησπέρα, το site δεν ανοίγει.',
    sentPrompt:
      'Αποστολέας: pelatis@example.com\nΘέμα: Πρόβλημα\n\nΚαλησπέρα, το site δεν ανοίγει.',
    rawResponse: '{}',
    parsedResult: parsedResult as unknown as Record<string, unknown> | null,
    model: 'openai/gpt-4o-mini',
    inputTokens: 1200,
    outputTokens: 180,
    latencyMs: 1450,
    promptVersion: 'v3',
    settingsVersion: 7,
    createdAt: '2026-07-29T09:00:05.000Z',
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

function mount(overrides: Partial<ProcessedMessageDetail> = {}) {
  return mountSuspended(DecisionCard, {
    props: { message: message(overrides), thresholds: THRESHOLDS },
  });
}

describe('DecisionCard — TICKETED', () => {
  it('δείχνει ότι έγινε ticket, με την κατηγορία και το summary του μοντέλου', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('ticket');
    expect(text).toContain('hosting');
    expect(text).toContain('Το site δεν φορτώνει από το πρωί.');
  });

  it('δείχνει την εμπιστοσύνη δίπλα στο κατώφλι της', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('92%');
    expect(text).toContain('70%');
  });

  it('δείχνει το ticket του Desk με δυνατότητα αντιγραφής', async () => {
    const wrapper = await mount();

    expect(wrapper.text()).toContain('1234');
    expect(wrapper.find('[data-testid="copy-desk-ticket"]').exists()).toBe(true);
  });

  it('δείχνει το τμήμα με την ανθρώπινη ετικέτα του όταν υπάρχει', async () => {
    const wrapper = await mountSuspended(DecisionCard, {
      props: {
        message: message({
          decision: classification({
            department: 'support',
            departmentConfidence: 0.88,
          }),
        }),
        thresholds: THRESHOLDS,
        departmentLabel: (key: string) =>
          key === 'support' ? 'Υποστήριξη' : key,
      },
    });

    expect(wrapper.text()).toContain('Υποστήριξη');
    expect(wrapper.text()).toContain('support');
  });

  it('χωρίς ticket δεν δείχνει κουμπί αντιγραφής για ticket που δεν υπάρχει', async () => {
    const wrapper = await mount({ deskTicketId: null });

    expect(wrapper.find('[data-testid="copy-desk-ticket"]').exists()).toBe(
      false,
    );
  });

  it('D29 — λέει γιατί λείπει το ticket όταν οι εγγραφές Desk ήταν κλειστές', async () => {
    const wrapper = await mount({
      deskTicketId: null,
      deskWritesEnabled: false,
    });

    expect(
      wrapper.find('[data-testid="desk-ticket-missing-reason"]').exists(),
    ).toBe(true);
    expect(wrapper.text()).toContain('απενεργοποιημένες');
    expect(wrapper.find('[data-testid="copy-desk-ticket"]').exists()).toBe(
      false,
    );
  });
});

describe('DecisionCard — SKIPPED', () => {
  it('λέει γιατί απορρίφθηκε όταν το έκοψε κανόνας', async () => {
    const wrapper = await mount({
      status: 'SKIPPED',
      decisionPath: 'RULE',
      decision: null,
    });

    expect(wrapper.text()).toContain('κανόνα');
    expect(wrapper.text()).toContain('Απορρίφθηκε');
  });

  it('δείχνει την ταξινόμηση από το audit και το δηλώνει — το decision δεν αποθηκεύεται στα SKIP', async () => {
    const wrapper = await mount({
      status: 'SKIPPED',
      decisionPath: 'LLM',
      decision: null,
      audits: [
        audit(
          classification({
            isSupportRequest: false,
            confidence: 0.95,
            summary: 'Διαφημιστικό newsletter.',
          }),
        ),
      ],
    });

    const text = wrapper.text();
    expect(text).toContain('Διαφημιστικό newsletter.');
    expect(text).toContain('audit');
  });
});

describe('DecisionCard — ο λόγος της απόφασης (D37)', () => {
  it('δείχνει την ελληνική ετικέτα, τον ωμό κωδικό και την ένδειξη', async () => {
    const wrapper = await mount({
      status: 'SKIPPED',
      decisionPath: 'RULE',
      decision: null,
      decisionReason: 'AUTO_SUBMITTED',
      decisionDetail: 'precedence',
    });

    const text = wrapper.text();

    expect(wrapper.find('[data-testid="decision-reason"]').exists()).toBe(true);
    expect(text).toContain('Αυτόματο ή μαζικό μήνυμα');
    expect(text).toContain('AUTO_SUBMITTED');
    expect(text).toContain('precedence');
  });

  it('χωρίς ένδειξη δεν υπάρχει καθόλου η γραμμή — ούτε παύλα', async () => {
    const wrapper = await mount({
      status: 'SKIPPED',
      decisionPath: 'RULE',
      decision: null,
      decisionReason: 'DROP_SENDER',
      decisionDetail: null,
    });

    expect(wrapper.find('[data-testid="decision-reason"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="decision-detail"]').exists()).toBe(false);
  });

  it('χωρίς λόγο δείχνει παύλα και λέει ότι είναι μήνυμα πριν την καταγραφή', async () => {
    const wrapper = await mount({
      status: 'SKIPPED',
      decisionPath: 'RULE',
      decision: null,
      decisionReason: null,
      decisionDetail: null,
    });

    const row = wrapper.find('[data-testid="decision-reason"]');

    expect(row.exists()).toBe(true);
    expect(row.text()).toContain('—');
    expect(row.attributes('title')).toContain('πριν την καταγραφή');
  });
});

describe('DecisionCard — NEEDS_REVIEW', () => {
  it('βάζει τον λόγο πρώτο, πριν από κάθε άλλη λεπτομέρεια', async () => {
    const wrapper = await mount({
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
      decision: null,
      audits: [audit(classification({ confidence: 0.42 }))],
    });

    const text = wrapper.text();
    const reasonAt = text.indexOf('Χαμηλή εμπιστοσύνη');
    const summaryAt = text.indexOf('Το site δεν φορτώνει');

    expect(reasonAt).toBeGreaterThanOrEqual(0);
    expect(reasonAt).toBeLessThan(summaryAt);
    expect(text).toContain('42%');
  });

  it('δείχνει το σφάλμα σταδίου όταν κόλλησε η pipeline', async () => {
    const wrapper = await mount({
      status: 'NEEDS_REVIEW',
      decisionPath: 'FALLBACK',
      decision: null,
      lastError: 'llm:HTTP 502 από το OpenRouter',
      audits: [],
    });

    expect(wrapper.text()).toContain('llm');
    expect(wrapper.text()).toContain('502');
  });

  it('χωρίς καμία ταξινόμηση δεν αφήνει κενό πλαίσιο', async () => {
    const wrapper = await mount({
      status: 'NEEDS_REVIEW',
      decisionPath: 'FALLBACK',
      decision: null,
      audits: [],
    });

    expect(wrapper.text()).toContain('ταξινόμηση');
  });
});
