import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import {
  TRIAGE_DEFAULT_FILTERS,
  type TriageFilters,
} from '~/utils/triage-query';
import MessageFilters from './MessageFilters.vue';

interface SelectItem {
  label: string;
  value: string;
}

/** Ό,τι χρειάζεται το test από ένα `USelect` — τίποτα από τα εσωτερικά του. */
interface SelectHandle {
  props(key: string): unknown;
  vm: { $emit(event: string, ...args: unknown[]): void };
}

function mount(overrides: Partial<TriageFilters> = {}) {
  return mountSuspended(MessageFilters, {
    props: {
      filters: { ...TRIAGE_DEFAULT_FILTERS, ...overrides },
      search: '',
    },
  });
}

/**
 * Το `USelect` του Nuxt UI δεν είναι `<select>` — ανοίγει popover του reka-ui.
 * Το test δεν έχει δουλειά να το ανοίξει: εντοπίζει το select **από τις
 * επιλογές του** και στέλνει την ίδια τιμή που θα έστελνε ο χρήστης.
 */
function selectWithOption(
  wrapper: Awaited<ReturnType<typeof mount>>,
  value: string,
): SelectHandle {
  const found = wrapper
    .findAllComponents({ name: 'USelect' })
    .find((select) =>
      ((select.props('items') ?? []) as SelectItem[]).some(
        (item) => item.value === value,
      ),
    );

  if (found === undefined) {
    throw new Error(`Κανένα USelect δεν προσφέρει την επιλογή "${value}".`);
  }

  return found as unknown as SelectHandle;
}

describe('MessageFilters — φίλτρο λόγου (D37)', () => {
  it('προσφέρει κάθε κωδικό λόγου με την ελληνική ετικέτα του', async () => {
    const wrapper = await mount();
    const items = selectWithOption(wrapper, 'AUTO_SUBMITTED').props(
      'items',
    ) as SelectItem[];

    const values = items.map((item) => item.value);

    expect(values).toContain('DROP_SENDER');
    expect(values).toContain('LOW_CONFIDENCE');
    expect(values).toContain('CONTENT_BLOCKED_SENSITIVE');
    expect(items[0]?.label).toContain('Όλοι οι λόγοι');
    expect(
      items.find((item) => item.value === 'AUTO_SUBMITTED')?.label,
    ).toContain('Αυτόματο');
  });

  it('η επιλογή λόγου γράφεται στα φίλτρα ως reason', async () => {
    const wrapper = await mount();

    selectWithOption(wrapper, 'AUTO_SUBMITTED').vm.$emit(
      'update:modelValue',
      'AUTO_SUBMITTED',
    );

    expect(wrapper.emitted('update:filters')?.at(-1)).toEqual([
      { reason: 'AUTO_SUBMITTED' },
    ]);
  });

  it('το «Όλοι οι λόγοι» μηδενίζει το φίλτρο αντί να στείλει ψευτο-κωδικό', async () => {
    const wrapper = await mount({ reason: 'AUTO_SUBMITTED' });
    const select = selectWithOption(wrapper, 'AUTO_SUBMITTED');

    expect(select.props('modelValue')).toBe('AUTO_SUBMITTED');

    select.vm.$emit('update:modelValue', '__all__');

    expect(wrapper.emitted('update:filters')?.at(-1)).toEqual([
      { reason: null },
    ]);
  });

  it('με ενεργό μόνο τον λόγο εμφανίζεται το «Καθάρισμα» και ζητά μηδενισμό', async () => {
    const wrapper = await mount({ reason: 'LOW_CONFIDENCE' });
    const reset = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Καθάρισμα'));

    expect(reset).toBeDefined();

    await reset!.trigger('click');

    expect(wrapper.emitted('reset')).toHaveLength(1);
  });
});

describe('MessageFilters — τα υπόλοιπα φίλτρα μένουν όπως ήταν', () => {
  it('η επιλογή status γράφεται στα φίλτρα', async () => {
    const wrapper = await mount();

    selectWithOption(wrapper, 'NEEDS_REVIEW').vm.$emit(
      'update:modelValue',
      'NEEDS_REVIEW',
    );

    expect(wrapper.emitted('update:filters')?.at(-1)).toEqual([
      { status: 'NEEDS_REVIEW' },
    ]);
  });

  it('η επιλογή μονοπατιού γράφεται στα φίλτρα', async () => {
    const wrapper = await mount();

    selectWithOption(wrapper, 'THREAD_MATCH').vm.$emit(
      'update:modelValue',
      'THREAD_MATCH',
    );

    expect(wrapper.emitted('update:filters')?.at(-1)).toEqual([
      { decisionPath: 'THREAD_MATCH' },
    ]);
  });

  it('χωρίς κανένα φίλτρο δεν υπάρχει κουμπί καθαρίσματος', async () => {
    const wrapper = await mount();

    expect(
      wrapper.findAll('button').some((b) => b.text().includes('Καθάρισμα')),
    ).toBe(false);
  });
});
