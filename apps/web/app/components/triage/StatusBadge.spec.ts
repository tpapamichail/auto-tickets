import { PROCESSED_MESSAGE_STATUSES } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import StatusBadge from './StatusBadge.vue';

describe('StatusBadge', () => {
  it('γράφει την ελληνική ετικέτα, όχι το enum της βάσης', async () => {
    const wrapper = await mountSuspended(StatusBadge, {
      props: { status: 'NEEDS_REVIEW' },
    });

    expect(wrapper.text()).toContain('Χρειάζεται έλεγχο');
    expect(wrapper.text()).not.toContain('NEEDS_REVIEW');
  });

  it('κρατά το enum στο title, ώστε να μη χαθεί η τιμή του API', async () => {
    const wrapper = await mountSuspended(StatusBadge, {
      props: { status: 'NEEDS_REVIEW' },
    });

    expect(wrapper.attributes('title')).toContain('NEEDS_REVIEW');
  });

  it('αποδίδει κάθε status του συμβολαίου χωρίς κενή ετικέτα', async () => {
    for (const status of PROCESSED_MESSAGE_STATUSES) {
      const wrapper = await mountSuspended(StatusBadge, { props: { status } });

      expect(wrapper.text().trim()).not.toBe('');
    }
  });
});
