import type { ReplayResultView, ReplayRunCounters } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import ReplayDiffTable from './ReplayDiffTable.vue';

const COUNTERS: ReplayRunCounters = {
  matched: 120,
  eligible: 100,
  ineligible: 20,
  processed: 100,
  changed: 12,
  failed: 3,
};

function result(overrides: Partial<ReplayResultView> = {}): ReplayResultView {
  return {
    id: 'res-1',
    runId: 'run-1',
    auditId: 'audit-1',
    zohoMessageId: 'msg-42',
    oldDecision: {
      classification: {
        isSupportRequest: false,
        confidence: 0.6,
        reasoning: 'Μοιάζει με newsletter.',
        category: 'billing',
        priority: 'Low',
        suggestedSubject: 'Προσφορά',
        summary: 'Διαφημιστικό.',
        containsCredentials: false,
      },
      status: 'SKIPPED',
      decisionPath: 'LLM',
    },
    newDecision: {
      classification: {
        isSupportRequest: true,
        confidence: 0.93,
        reasoning: 'Ζητά βοήθεια για το hosting.',
        category: 'hosting',
        priority: 'Normal',
        suggestedSubject: 'Πρόβλημα φιλοξενίας',
        summary: 'Το site δεν φορτώνει.',
        containsCredentials: false,
      },
      outcome: { kind: 'CREATE_TICKET' },
    },
    changed: true,
    changedFields: ['isSupportRequest', 'category', 'decision.kind'],
    usage: { inputTokens: 1200, outputTokens: 180 },
    createdAt: '2026-07-31T09:00:10.000Z',
    message: {
      subject: 'Δεν ανοίγει το site',
      fromAddress: 'pelatis@example.com',
      receivedTime: '2026-07-29T09:00:00.000Z',
    },
    ...overrides,
  };
}

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(ReplayDiffTable, {
    props: {
      items: [result()],
      total: 12,
      page: 1,
      pageSize: 25,
      changed: 'true',
      status: 'ready',
      error: null,
      counters: COUNTERS,
      ...props,
    },
  });
}

describe('ReplayDiffTable — η σύνοψη', () => {
  it('λέει πόσες αποφάσεις αλλάζουν από πόσες έτρεξαν και πόσες απέτυχαν', async () => {
    const summary = (await mount()).find('[data-testid="replay-diff-summary"]');

    expect(summary.exists()).toBe(true);
    expect(summary.text()).toContain('12');
    expect(summary.text()).toContain('100');
    expect(summary.text()).toContain('3');
  });

  it('δείχνει τα tokens της σελίδας, δηλωμένα ως τέτοια — ποτέ ως σύνολο run', async () => {
    const summary = (await mount()).find('[data-testid="replay-diff-tokens"]');

    expect(summary.text()).toContain('1200');
    expect(summary.text()).toContain('180');
    expect(summary.text()).toContain('σελίδ');
  });
});

describe('ReplayDiffTable — το φίλτρο', () => {
  it('δείχνει ενεργό το «μόνο τα αλλαγμένα» — ο λόγος ύπαρξης του πίνακα', async () => {
    const wrapper = await mount();

    expect(
      wrapper.find('[data-testid="replay-filter-changed"]').attributes('aria-pressed'),
    ).toBe('true');
    expect(
      wrapper.find('[data-testid="replay-filter-all"]').attributes('aria-pressed'),
    ).toBe('false');
  });

  it('η εναλλαγή ζητά άλλο φίλτρο αντί να φιλτράρει τοπικά', async () => {
    const wrapper = await mount();

    await wrapper.find('[data-testid="replay-filter-all"]').trigger('click');

    expect(wrapper.emitted('update:changed')?.[0]).toEqual(['all']);
  });
});

describe('ReplayDiffTable — οι γραμμές', () => {
  it('επισημαίνει ποια πεδία άλλαξαν, με το παλιό δίπλα στο νέο', async () => {
    const wrapper = await mount();
    const fields = wrapper.findAll('[data-testid="replay-changed-field"]');

    expect(fields).toHaveLength(3);

    const text = wrapper.text();
    expect(text).toContain('billing');
    expect(text).toContain('hosting');
    expect(text).toContain('SKIP');
    expect(text).toContain('CREATE_TICKET');
  });

  it('δείχνει θέμα και αποστολέα από το read-model', async () => {
    const text = (await mount()).text();

    expect(text).toContain('Δεν ανοίγει το site');
    expect(text).toContain('pelatis@example.com');
  });

  it('το link πάει στη λεπτομέρεια triage του μηνύματος — εκεί ζει το prompt', async () => {
    const wrapper = await mount();
    const link = wrapper.find('[data-testid="replay-triage-link"]');

    expect(link.attributes('href')).toBe('/triage/msg-42');
  });

  it('μήνυμα που δεν υπάρχει πια στο read-model το λέει, δεν αφήνει κενό', async () => {
    const wrapper = await mount({ items: [result({ message: null })] });

    expect(wrapper.text()).toContain('δεν υπάρχει');
    expect(wrapper.find('[data-testid="replay-triage-link"]').exists()).toBe(
      true,
    );
  });

  it('γραμμή που απέτυχε δείχνει τον κωδικό, όχι κενή νέα απόφαση', async () => {
    const wrapper = await mount({
      items: [
        result({
          newDecision: null,
          changed: false,
          changedFields: [],
          error: 'SCHEMA_MISMATCH',
          usage: null,
        }),
      ],
    });

    expect(wrapper.text()).toContain('SCHEMA_MISMATCH');
  });

  it('χωρίς αποτελέσματα λέει τι σημαίνει αυτό για το τρέχον φίλτρο', async () => {
    const wrapper = await mount({ items: [], total: 0 });

    expect(wrapper.text()).toContain('Καμία απόφαση δεν αλλάζει');
  });

  it('σφάλμα φόρτωσης φαίνεται και δεν διαβάζεται ως «καμία αλλαγή»', async () => {
    const wrapper = await mount({
      items: [],
      total: 0,
      status: 'error',
      error: 'το api απάντησε 500',
    });

    expect(wrapper.text()).toContain('500');
    expect(wrapper.text()).not.toContain('Καμία απόφαση δεν αλλάζει');
  });
});
