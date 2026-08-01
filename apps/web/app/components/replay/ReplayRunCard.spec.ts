import type { ReplayRun } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import ReplayRunCard from './ReplayRunCard.vue';

function run(overrides: Partial<ReplayRun> = {}): ReplayRun {
  return {
    id: 'run-1',
    filters: { limit: 500, status: 'NEEDS_REVIEW' },
    candidateConfig: {
      model: 'anthropic/claude-3-5-haiku',
      temperature: 0.2,
      llmSupportConfidenceThreshold: 0.75,
      llmNotSupportConfidenceThreshold: 0.85,
      llmDepartmentConfidenceThreshold: 0.7,
      llmSkippedRuleConfidenceThreshold: 0.7,
      zohoDeskDepartments: [],
      zohoMailSkippedRules: [],
      zohoDeskPriorities: [],
    },
    counters: {
      matched: 120,
      eligible: 100,
      ineligible: 20,
      processed: 40,
      changed: 7,
      failed: 2,
    },
    status: 'RUNNING',
    promptVersion: 'v3',
    settingsVersion: 7,
    createdAt: '2026-07-31T09:00:00.000Z',
    updatedAt: '2026-07-31T09:01:00.000Z',
    ...overrides,
  };
}

const LABELS = {
  model: 'Μοντέλο',
  temperature: 'Θερμοκρασία μοντέλου',
  llmSupportConfidenceThreshold: 'Κατώφλι εμπιστοσύνης για SUPPORT',
};

function mount(overrides: Partial<ReplayRun> = {}, props: object = {}) {
  return mountSuspended(ReplayRunCard, {
    props: { run: run(overrides), configLabels: LABELS, ...props },
  });
}

describe('ReplayRunCard — η πρόοδος', () => {
  it('δείχνει πόσα έτρεξαν από πόσα επιλέξιμα όσο το run τρέχει', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('40');
    expect(text).toContain('100');
    expect(wrapper.find('[data-testid="replay-progress"]').exists()).toBe(true);
  });

  it('δείχνει πόσες αποφάσεις αλλάζουν και πόσα μηνύματα απέτυχαν', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('7');
    expect(text).toContain('2');
    expect(text).toContain('αλλάζ');
  });

  it('D34 — τα μη αναπαράξιμα λέγονται με μία φράση, ποτέ σιωπηλά', async () => {
    const wrapper = await mount();
    const sentence = wrapper.find('[data-testid="replay-ineligible"]');

    expect(sentence.exists()).toBe(true);
    expect(sentence.text()).toContain('20');
    expect(sentence.text()).toContain('prompt');
  });

  it('χωρίς μη αναπαράξιμα το λέει κι αυτό — η φράση δεν εξαφανίζεται', async () => {
    const wrapper = await mount({
      counters: {
        matched: 100,
        eligible: 100,
        ineligible: 0,
        processed: 100,
        changed: 0,
        failed: 0,
      },
      status: 'DONE',
    });

    expect(wrapper.find('[data-testid="replay-ineligible"]').exists()).toBe(
      true,
    );
  });

  it('σε FAILED δείχνει το σφάλμα του run πλήρες', async () => {
    const wrapper = await mount({
      status: 'FAILED',
      error: 'BREAKER_OPEN: ο διακόπτης του πειράματος άνοιξε στα 12 μηνύματα',
    });

    const alert = wrapper.find('[data-testid="replay-run-error"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('BREAKER_OPEN');
    expect(alert.text()).toContain('12 μηνύματα');
  });
});

describe('ReplayRunCard — τι έτρεξε το πείραμα', () => {
  it('δείχνει το candidate config με τις ετικέτες του settings schema', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('Μοντέλο');
    expect(text).toContain('anthropic/claude-3-5-haiku');
    expect(text).toContain('Θερμοκρασία μοντέλου');
    expect(text).toContain('0,2');
  });

  it('δεν δείχνει ποτέ τις τρεις λίστες ως τιμές — μόνο ό,τι διαβάζεται', async () => {
    const wrapper = await mount();

    expect(wrapper.text()).not.toContain('zohoDeskDepartments');
  });

  it('δείχνει την έκδοση prompt και ρυθμίσεων της παραγωγής τη στιγμή του run', async () => {
    const wrapper = await mount();
    const text = wrapper.text();

    expect(text).toContain('v3');
    expect(text).toContain('7');
  });

  it('δίνει σύνδεσμο προς το run όταν του ζητηθεί', async () => {
    const wrapper = await mount({}, { to: '/replay/run-1' });

    expect(wrapper.find('a').attributes('href')).toBe('/replay/run-1');
  });

  it('χωρίς σύνδεσμο δεν φτιάχνει σύνδεσμο', async () => {
    const wrapper = await mount();

    expect(wrapper.find('a').exists()).toBe(false);
  });
});
