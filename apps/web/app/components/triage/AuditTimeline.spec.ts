import type { ClassificationAuditView } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import AuditTimeline from './AuditTimeline.vue';

function audit(
  overrides: Partial<ClassificationAuditView> = {},
): ClassificationAuditView {
  return {
    zohoMessageId: 'msg-1',
    redactedInput: 'Καλησπέρα, το site δεν ανοίγει.',
    sentPrompt:
      'Αποστολέας: pelatis@example.com\nΘέμα: Πρόβλημα\n\nΚαλησπέρα, το site δεν ανοίγει.',
    rawResponse: '{"category":"hosting"}',
    parsedResult: { category: 'hosting', confidence: 0.92 },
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

describe('AuditTimeline', () => {
  it('χωρίς εγγραφές λέει ότι το μοντέλο δεν κλήθηκε — δεν δείχνει κενό πλαίσιο', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: { audits: [] },
    });

    expect(wrapper.findAll('[data-testid="audit-entry"]')).toHaveLength(0);
    expect(wrapper.text()).toContain('Καμία');
  });

  it('με μία εγγραφή δείχνει μοντέλο, prompt, έκδοση ρυθμίσεων και tokens', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: { audits: [audit()] },
    });

    const text = wrapper.text();
    expect(wrapper.findAll('[data-testid="audit-entry"]')).toHaveLength(1);
    expect(text).toContain('openai/gpt-4o-mini');
    expect(text).toContain('v3');
    expect(text).toContain('7');
    expect(text).toContain('1200');
    expect(text).toContain('180');
  });

  it('δείχνει το πλήρες structured output ως JSON', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: { audits: [audit()] },
    });

    expect(wrapper.text()).toContain('"category": "hosting"');
  });

  it('με πολλές εγγραφές τις δείχνει όλες, με τη σειρά που ήρθαν — νεότερη πρώτη', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: {
        audits: [
          audit({ promptVersion: 'v4', createdAt: '2026-07-29T10:00:00.000Z' }),
          audit({ promptVersion: 'v3', createdAt: '2026-07-29T09:00:00.000Z' }),
          audit({ promptVersion: 'v2', createdAt: '2026-07-29T08:00:00.000Z' }),
        ],
      },
    });

    const entries = wrapper.findAll('[data-testid="audit-entry"]');

    expect(entries).toHaveLength(3);
    expect(entries[0]?.text()).toContain('v4');
    expect(entries[2]?.text()).toContain('v2');
  });

  it('εγγραφή χωρίς parsedResult δείχνει την ωμή απάντηση — εκεί φαίνεται τι απέτυχε', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: {
        audits: [audit({ parsedResult: null, rawResponse: 'δεν είναι JSON' })],
      },
    });

    expect(wrapper.text()).toContain('δεν είναι JSON');
  });

  it('με sentPrompt γεμάτο δείχνει το αυτούσιο prompt, όχι το redactedInput', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: {
        audits: [
          audit({
            sentPrompt:
              'Αποστολέας: pelatis@example.com\nΘέμα: Πρόβλημα\n\nΚαλησπέρα, το site δεν ανοίγει.',
            redactedInput: 'Καλησπέρα, το site δεν ανοίγει.',
          }),
        ],
      },
    });

    const text = wrapper.text();
    expect(text).toContain('Τι στάλθηκε στο μοντέλο (αυτούσιο)');
    expect(text).toContain('Αποστολέας: pelatis@example.com');
    expect(text).not.toContain('Τι είδε το μοντέλο (καθαρισμένο)');
  });

  it('με sentPrompt κενό δείχνει το redactedInput με τη σημερινή ετικέτα', async () => {
    const wrapper = await mountSuspended(AuditTimeline, {
      props: {
        audits: [
          audit({
            sentPrompt: '',
            redactedInput: 'Καλησπέρα, το site δεν ανοίγει.',
          }),
        ],
      },
    });

    const text = wrapper.text();
    expect(text).toContain('Τι είδε το μοντέλο (καθαρισμένο)');
    expect(text).toContain('Καλησπέρα, το site δεν ανοίγει.');
    expect(text).not.toContain('Τι στάλθηκε στο μοντέλο (αυτούσιο)');
  });
});
