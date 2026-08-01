import type { OperatorAction } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import OperatorActionsTrace from './OperatorActionsTrace.vue';

function action(overrides: Partial<OperatorAction> = {}): OperatorAction {
  return {
    action: 'APPROVE',
    at: '2026-07-31T09:00:00.000Z',
    outcome: 'OK',
    ...overrides,
  };
}

describe('OperatorActionsTrace', () => {
  it('χωρίς ενέργειες λέει ότι δεν έχει επέμβει κανείς — όχι κενό πλαίσιο', async () => {
    const wrapper = await mountSuspended(OperatorActionsTrace, {
      props: { actions: [] },
    });

    expect(wrapper.findAll('[data-testid="operator-action"]')).toHaveLength(0);
    expect(wrapper.text()).toContain('Καμία');
  });

  it('δείχνει τις ενέργειες με τη σειρά που έγιναν — παλαιότερη πρώτη', async () => {
    const wrapper = await mountSuspended(OperatorActionsTrace, {
      props: {
        actions: [
          action({
            action: 'RERUN',
            at: '2026-07-31T08:00:00.000Z',
            outcome: 'OK',
          }),
          action({
            action: 'DISMISS',
            at: '2026-07-31T09:30:00.000Z',
            outcome: 'PARTIAL',
          }),
        ],
      },
    });

    const entries = wrapper.findAll('[data-testid="operator-action"]');

    expect(entries).toHaveLength(2);
    expect(entries[0]?.text()).toContain('Ξανατρέξιμο');
    expect(entries[1]?.text()).toContain('Απόρριψη');
  });

  it('δείχνει την έκβαση με ελληνική ετικέτα, ποτέ σκέτο enum', async () => {
    const wrapper = await mountSuspended(OperatorActionsTrace, {
      props: { actions: [action({ outcome: 'PENDING' })] },
    });

    const text = wrapper.text();
    expect(text).not.toContain('PENDING');
    expect(text).toContain('Εκκρεμεί');
  });

  it('δείχνει τα params της ενέργειας — τι ακριβώς εγκρίθηκε', async () => {
    const wrapper = await mountSuspended(OperatorActionsTrace, {
      props: {
        actions: [
          action({
            params: {
              category: 'hosting',
              departmentKey: 'support',
              priorityKey: 'urgent',
            },
          }),
        ],
      },
    });

    const text = wrapper.text();
    expect(text).toContain('category');
    expect(text).toContain('hosting');
    expect(text).toContain('support');
    expect(text).toContain('urgent');
  });

  it('δείχνει τον κωδικό σφάλματος όταν η ενέργεια δεν πέτυχε', async () => {
    const wrapper = await mountSuspended(OperatorActionsTrace, {
      props: {
        actions: [
          action({
            action: 'RERUN',
            outcome: 'FAILED',
            error: 'QUEUE_UNAVAILABLE',
          }),
        ],
      },
    });

    const text = wrapper.text();
    expect(text).toContain('Απέτυχε');
    expect(text).toContain('QUEUE_UNAVAILABLE');
  });
});
