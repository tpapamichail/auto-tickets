import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import StringListInput from './StringListInput.vue';

async function mount(modelValue: string[]) {
  return mountSuspended(StringListInput, { props: { modelValue } });
}

/** Γράφει μια τιμή και πατά Enter — ό,τι ακριβώς κάνει ο χειριστής. */
async function type(
  wrapper: Awaited<ReturnType<typeof mount>>,
  value: string,
): Promise<void> {
  const input = wrapper.find('input');
  await input.setValue(value);
  await input.trigger('keydown', { key: 'Enter' });
}

describe('StringListInput', () => {
  it('δείχνει κάθε αποθηκευμένη τιμή ως ξεχωριστό tag', async () => {
    const wrapper = await mount(['spam.example', 'ads.example']);

    expect(wrapper.text()).toContain('spam.example');
    expect(wrapper.text()).toContain('ads.example');
  });

  it('κανονικοποιεί τη νέα τιμή όπως το api — πεζά και χωρίς κενά στις άκρες', async () => {
    const wrapper = await mount([]);

    await type(wrapper, '  Spam.Example  ');

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      ['spam.example'],
    ]);
  });

  it('κρατά τις υπάρχουσες τιμές όταν προστίθεται νέα', async () => {
    const wrapper = await mount(['spam.example']);

    await type(wrapper, 'ads.example');

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      ['spam.example', 'ads.example'],
    ]);
  });

  it('κενή τιμή δεν γίνεται tag', async () => {
    const wrapper = await mount([]);

    await type(wrapper, '   ');

    const emitted = wrapper.emitted('update:modelValue') ?? [];
    expect(emitted.at(-1) ?? [[]]).toEqual([[]]);
  });
});
