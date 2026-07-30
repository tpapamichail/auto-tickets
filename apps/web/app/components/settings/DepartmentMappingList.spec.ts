import type { DepartmentMapping } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import type { DiscoveryEntry } from '~/stores/discovery';
import DepartmentMappingList from './DepartmentMappingList.vue';

function department(
  overrides: Partial<DepartmentMapping> = {},
): DepartmentMapping {
  return {
    key: 'support',
    label: 'Υποστήριξη',
    description: 'Τεχνικά αιτήματα πελατών.',
    zohoDepartmentId: 'dep-1',
    ...overrides,
  };
}

const READY: DiscoveryEntry = {
  status: 'ready',
  options: [
    { value: 'dep-1', label: 'Τεχνικό' },
    { value: 'dep-2', label: 'Πωλήσεις', hint: 'προεπιλογή του οργανισμού' },
  ],
  error: null,
};

async function mount(
  modelValue: DepartmentMapping[],
  discovery: DiscoveryEntry = READY,
) {
  return mountSuspended(DepartmentMappingList, {
    props: { modelValue, discovery },
  });
}

function rows(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.findAll('[data-testid="department-row"]');
}

function lastEmit(
  wrapper: Awaited<ReturnType<typeof mount>>,
): DepartmentMapping[] {
  const emitted = wrapper.emitted('update:modelValue');
  return (emitted?.at(-1)?.[0] ?? []) as DepartmentMapping[];
}

describe('DepartmentMappingList — γραμμές', () => {
  it('χωρίς τμήματα εξηγεί τι σημαίνει η κενή λίστα αντί να δείχνει άδειο πίνακα', async () => {
    const wrapper = await mount([]);

    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.text()).toContain('προεπιλεγμένο τμήμα');
  });

  it('δείχνει μία γραμμή ανά τμήμα', async () => {
    const wrapper = await mount([
      department(),
      department({ key: 'sales', label: 'Πωλήσεις', zohoDepartmentId: 'dep-2' }),
    ]);

    expect(rows(wrapper)).toHaveLength(2);
  });

  it('η προσθήκη βάζει κενή γραμμή στο τέλος — δεν πειράζει τις υπάρχουσες', async () => {
    const wrapper = await mount([department()]);

    await wrapper.find('[data-testid="add-department"]').trigger('click');

    const next = lastEmit(wrapper);
    expect(next).toHaveLength(2);
    expect(next[0]?.key).toBe('support');
    expect(next[1]).toEqual({
      key: '',
      label: '',
      description: '',
      zohoDepartmentId: '',
    });
  });

  it('η αφαίρεση βγάζει τη σωστή γραμμή', async () => {
    const wrapper = await mount([
      department(),
      department({ key: 'sales', zohoDepartmentId: 'dep-2' }),
    ]);

    await wrapper
      .findAll('[data-testid="remove-department"]')[0]!
      .trigger('click');

    expect(lastEmit(wrapper).map((entry) => entry.key)).toEqual(['sales']);
  });

  it('η αναδιάταξη αλλάζει τη σειρά — η σειρά είναι επιλογή του χειριστή', async () => {
    const wrapper = await mount([
      department(),
      department({ key: 'sales', zohoDepartmentId: 'dep-2' }),
    ]);

    await wrapper.findAll('[data-testid="move-up"]')[1]!.trigger('click');

    expect(lastEmit(wrapper).map((entry) => entry.key)).toEqual([
      'sales',
      'support',
    ]);
  });

  it('η πρώτη γραμμή δεν ανεβαίνει και η τελευταία δεν κατεβαίνει', async () => {
    const wrapper = await mount([
      department(),
      department({ key: 'sales', zohoDepartmentId: 'dep-2' }),
    ]);

    const up = wrapper.findAll('[data-testid="move-up"]');
    const down = wrapper.findAll('[data-testid="move-down"]');

    expect(up[0]!.attributes('disabled')).toBeDefined();
    expect(down[1]!.attributes('disabled')).toBeDefined();
  });

  it('στα 20 τμήματα η προσθήκη κλείνει, με το όριο του api γραμμένο', async () => {
    const many = Array.from({ length: 20 }, (_unused, index) =>
      department({ key: `d${index}` }),
    );
    const wrapper = await mount(many);

    expect(
      wrapper.find('[data-testid="add-department"]').attributes('disabled'),
    ).toBeDefined();
    expect(wrapper.text()).toContain('20 τμήματα');
  });
});

describe('DepartmentMappingList — έλεγχοι με τα μηνύματα του api', () => {
  function errors(wrapper: Awaited<ReturnType<typeof mount>>): string {
    return wrapper
      .findAll('[data-testid="department-error"]')
      .map((node) => node.text())
      .join(' | ');
  }

  it('δύο ίδια key δείχνουν το μήνυμα μοναδικότητας του T37', async () => {
    const wrapper = await mount([
      department(),
      department({ zohoDepartmentId: 'dep-2' }),
    ]);

    expect(errors(wrapper)).toContain(
      'τα key των τμημάτων πρέπει να είναι μοναδικά',
    );
  });

  it('key με κεφαλαία ή κενά δείχνει τον κανόνα μορφής', async () => {
    const wrapper = await mount([department({ key: 'Support Team' })]);

    expect(errors(wrapper)).toContain('πεζό λατινικό γράμμα');
  });

  it('key πάνω από 32 χαρακτήρες δείχνει το όριο', async () => {
    const wrapper = await mount([department({ key: 'a'.repeat(33) })]);

    expect(errors(wrapper)).toContain('32 χαρακτήρες');
  });

  it('χωρίς όνομα το λέει — το όνομα είναι υποχρεωτικό', async () => {
    const wrapper = await mount([department({ label: '' })]);

    expect(errors(wrapper)).toContain('το όνομα του τμήματος είναι υποχρεωτικό');
  });

  it('χωρίς περιγραφή το λέει — χωρίς αυτή το μοντέλο δεν έχει βάση να επιλέξει', async () => {
    const wrapper = await mount([department({ description: '' })]);

    expect(errors(wrapper)).toContain(
      'η περιγραφή του τμήματος είναι υποχρεωτική',
    );
  });

  it('περιγραφή πάνω από 200 χαρακτήρες δείχνει το όριο', async () => {
    const wrapper = await mount([department({ description: 'α'.repeat(201) })]);

    expect(errors(wrapper)).toContain('200 χαρακτήρες');
  });

  it('χωρίς Zoho department το λέει', async () => {
    const wrapper = await mount([department({ zohoDepartmentId: '' })]);

    expect(errors(wrapper)).toContain(
      'το id του τμήματος στο Zoho Desk είναι υποχρεωτικό',
    );
  });

  it('σωστά συμπληρωμένη λίστα δεν δείχνει κανένα σφάλμα', async () => {
    const wrapper = await mount([
      department(),
      department({ key: 'sales', zohoDepartmentId: 'dep-2' }),
    ]);

    expect(wrapper.findAll('[data-testid="department-error"]')).toHaveLength(0);
  });
});

describe('DepartmentMappingList — discovery', () => {
  it('με λίστα τμημάτων το πεδίο είναι επιλογή, όχι πληκτρολόγηση ID', async () => {
    const wrapper = await mount([department()]);

    expect(wrapper.find('[data-testid="department-select"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-testid="department-free-input"]').exists()).toBe(
      false,
    );
  });

  it('αποτυχία discovery δεν κλειδώνει τη γραμμή: ελεύθερη εισαγωγή με προειδοποίηση', async () => {
    const wrapper = await mount([department()], {
      status: 'error',
      options: [],
      error: 'Το Zoho Desk δεν απάντησε (HTTP 401).',
    });

    expect(wrapper.find('[data-testid="department-free-input"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('Το Zoho Desk δεν απάντησε');
  });

  it('όσο τρέχει η ανανέωση το select δεν γίνεται πεδίο κειμένου — η λίστα υπάρχει ακόμη', async () => {
    const wrapper = await mount([department()], {
      status: 'loading',
      options: READY.options,
      error: null,
    });

    expect(wrapper.find('[data-testid="department-select"]').exists()).toBe(
      true,
    );
  });

  it('το κουμπί ανανέωσης ζητά ρητά νέα λίστα', async () => {
    const wrapper = await mount([department()]);

    await wrapper.find('[data-testid="refresh-departments"]').trigger('click');

    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });
});
