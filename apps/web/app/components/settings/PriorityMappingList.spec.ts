import type { PriorityMapping } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import type { DiscoveryEntry } from '~/stores/discovery';
import PriorityMappingList from './PriorityMappingList.vue';

function priority(overrides: Partial<PriorityMapping> = {}): PriorityMapping {
  return {
    key: 'urgent',
    label: 'Επείγον',
    description: 'Ο πελάτης έχει σταματήσει να δουλεύει.',
    zohoPriority: 'High',
    ...overrides,
  };
}

const READY: DiscoveryEntry = {
  status: 'ready',
  options: [
    { value: 'High', label: 'High' },
    { value: 'Medium', label: 'Medium' },
    { value: 'Normal', label: 'Normal' },
  ],
  error: null,
};

async function mount(
  modelValue: PriorityMapping[],
  discovery: DiscoveryEntry = READY,
) {
  return mountSuspended(PriorityMappingList, {
    props: { modelValue, discovery },
  });
}

function rows(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.findAll('[data-testid="priority-row"]');
}

function lastEmit(
  wrapper: Awaited<ReturnType<typeof mount>>,
): PriorityMapping[] {
  const emitted = wrapper.emitted('update:modelValue');
  return (emitted?.at(-1)?.[0] ?? []) as PriorityMapping[];
}

describe('PriorityMappingList — γραμμές', () => {
  /**
   * D31: κενή λίστα σημαίνει «όπως πριν» — το D13 παραμένει η προεπιλογή. Ένας
   * άδειος πίνακας θα διαβαζόταν ως «καμία προτεραιότητα», που είναι το
   * αντίθετο από ό,τι συμβαίνει.
   */
  it('χωρίς προτεραιότητες εξηγεί ότι ισχύουν Normal, Medium, High του Desk', async () => {
    const wrapper = await mount([]);

    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.text()).toContain('Normal, Medium, High');
  });

  it('δείχνει μία γραμμή ανά προτεραιότητα', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', label: 'Κανονικό', zohoPriority: 'Normal' }),
    ]);

    expect(rows(wrapper)).toHaveLength(2);
  });

  it('η προσθήκη βάζει κενή γραμμή στο τέλος — δεν πειράζει τις υπάρχουσες', async () => {
    const wrapper = await mount([priority()]);

    await wrapper.find('[data-testid="add-priority"]').trigger('click');

    const next = lastEmit(wrapper);
    expect(next).toHaveLength(2);
    expect(next[0]?.key).toBe('urgent');
    expect(next[1]).toEqual({
      key: '',
      label: '',
      description: '',
      zohoPriority: '',
    });
  });

  it('η επεξεργασία ενός πεδίου αλλάζει μόνο τη γραμμή του', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', label: 'Κανονικό', zohoPriority: 'Normal' }),
    ]);

    await wrapper
      .findAll('[data-testid="priority-label"] input')[1]!
      .setValue('Συνηθισμένο');

    const next = lastEmit(wrapper);
    expect(next[0]?.label).toBe('Επείγον');
    expect(next[1]).toEqual({
      key: 'normal',
      label: 'Συνηθισμένο',
      description: 'Ο πελάτης έχει σταματήσει να δουλεύει.',
      zohoPriority: 'Normal',
    });
  });

  it('η αφαίρεση βγάζει τη σωστή γραμμή', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', zohoPriority: 'Normal' }),
    ]);

    await wrapper.findAll('[data-testid="remove-priority"]')[0]!.trigger('click');

    expect(lastEmit(wrapper).map((entry) => entry.key)).toEqual(['normal']);
  });

  it('η αναδιάταξη αλλάζει τη σειρά — η σειρά είναι επιλογή του χειριστή', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', zohoPriority: 'Normal' }),
    ]);

    await wrapper.findAll('[data-testid="move-up"]')[1]!.trigger('click');

    expect(lastEmit(wrapper).map((entry) => entry.key)).toEqual([
      'normal',
      'urgent',
    ]);
  });

  it('η πρώτη γραμμή δεν ανεβαίνει και η τελευταία δεν κατεβαίνει', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', zohoPriority: 'Normal' }),
    ]);

    const up = wrapper.findAll('[data-testid="move-up"]');
    const down = wrapper.findAll('[data-testid="move-down"]');

    expect(up[0]!.attributes('disabled')).toBeDefined();
    expect(down[1]!.attributes('disabled')).toBeDefined();
  });

  it('στις 10 προτεραιότητες η προσθήκη κλείνει, με το όριο του api γραμμένο', async () => {
    const many = Array.from({ length: 10 }, (_unused, index) =>
      priority({ key: `p${index}` }),
    );
    const wrapper = await mount(many);

    expect(
      wrapper.find('[data-testid="add-priority"]').attributes('disabled'),
    ).toBeDefined();
    expect(wrapper.text()).toContain('10 προτεραιότητες');
  });
});

describe('PriorityMappingList — έλεγχοι με τα μηνύματα του api', () => {
  function errors(wrapper: Awaited<ReturnType<typeof mount>>): string {
    return wrapper
      .findAll('[data-testid="priority-error"]')
      .map((node) => node.text())
      .join(' | ');
  }

  it('δύο ίδια key δείχνουν το μήνυμα μοναδικότητας του T75', async () => {
    const wrapper = await mount([
      priority(),
      priority({ zohoPriority: 'Medium' }),
    ]);

    expect(errors(wrapper)).toContain(
      'τα key των προτεραιοτήτων πρέπει να είναι μοναδικά',
    );
  });

  it('key με κεφαλαία ή κενά δείχνει τον κανόνα μορφής', async () => {
    const wrapper = await mount([priority({ key: 'Very Urgent' })]);

    expect(errors(wrapper)).toContain('πεζό λατινικό γράμμα');
  });

  it('key πάνω από 32 χαρακτήρες δείχνει το όριο', async () => {
    const wrapper = await mount([priority({ key: 'a'.repeat(33) })]);

    expect(errors(wrapper)).toContain('32 χαρακτήρες');
  });

  it('χωρίς όνομα το λέει — το όνομα είναι υποχρεωτικό', async () => {
    const wrapper = await mount([priority({ label: '' })]);

    expect(errors(wrapper)).toContain(
      'το όνομα της προτεραιότητας είναι υποχρεωτικό',
    );
  });

  it('χωρίς περιγραφή το λέει — χωρίς αυτή το μοντέλο δεν έχει βάση να επιλέξει', async () => {
    const wrapper = await mount([priority({ description: '' })]);

    expect(errors(wrapper)).toContain(
      'η περιγραφή της προτεραιότητας είναι υποχρεωτική',
    );
  });

  it('περιγραφή πάνω από 200 χαρακτήρες δείχνει το όριο', async () => {
    const wrapper = await mount([priority({ description: 'α'.repeat(201) })]);

    expect(errors(wrapper)).toContain('200 χαρακτήρες');
  });

  it('χωρίς τιμή Zoho Desk το λέει — χωρίς αυτή κανένα ticket δεν δημιουργείται', async () => {
    const wrapper = await mount([priority({ zohoPriority: '' })]);

    expect(errors(wrapper)).toContain(
      'η τιμή της προτεραιότητας στο Zoho Desk είναι υποχρεωτική',
    );
  });

  it('σωστά συμπληρωμένη λίστα δεν δείχνει κανένα σφάλμα', async () => {
    const wrapper = await mount([
      priority(),
      priority({ key: 'normal', zohoPriority: 'Normal' }),
    ]);

    expect(wrapper.findAll('[data-testid="priority-error"]')).toHaveLength(0);
  });
});

describe('PriorityMappingList — discovery', () => {
  it('με λίστα του org η τιμή επιλέγεται, δεν πληκτρολογείται', async () => {
    const wrapper = await mount([priority()]);

    expect(wrapper.find('[data-testid="priority-select"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="priority-free-input"]').exists()).toBe(
      false,
    );
  });

  it('αποτυχία discovery δεν κλειδώνει τη γραμμή: ελεύθερο κείμενο με εξήγηση', async () => {
    const wrapper = await mount([priority()], {
      status: 'error',
      options: [],
      error: 'Το Zoho Desk δεν απάντησε (HTTP 401).',
    });

    expect(wrapper.find('[data-testid="priority-free-input"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('Το Zoho Desk δεν απάντησε');
  });

  /**
   * Κενή λίστα σημαίνει «δεν ξέρω» (λείπει scope, org που δεν εκθέτει το
   * picklist) — όχι «καμία επιτρεπτή τιμή». D19: το «δεν ξέρω» δεν είναι «όχι».
   */
  it('κενή απάντηση discovery δίνει ελεύθερο κείμενο, όχι άδειο select', async () => {
    const wrapper = await mount([priority()], {
      status: 'ready',
      options: [],
      error: null,
    });

    expect(wrapper.find('[data-testid="priority-free-input"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-testid="priority-select"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('γράφεται με το χέρι');
  });

  it('όσο τρέχει η ανανέωση το select δεν γίνεται πεδίο κειμένου — η λίστα υπάρχει ακόμη', async () => {
    const wrapper = await mount([priority()], {
      status: 'loading',
      options: READY.options,
      error: null,
    });

    expect(wrapper.find('[data-testid="priority-select"]').exists()).toBe(true);
  });

  it('το κουμπί ανανέωσης ζητά ρητά νέα λίστα', async () => {
    const wrapper = await mount([priority()]);

    await wrapper.find('[data-testid="refresh-priorities"]').trigger('click');

    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });
});
