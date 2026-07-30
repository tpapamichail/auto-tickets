import type { SkippedRule } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import type { DiscoveryEntry } from '~/stores/discovery';
import SkippedRuleList from './SkippedRuleList.vue';

function rule(overrides: Partial<SkippedRule> = {}): SkippedRule {
  return {
    key: 'advertising',
    label: 'Διαφημιστικά',
    description: 'Newsletters και προωθητικά email.',
    disposition: 'move',
    folderId: 'folder-1',
    labelId: '',
    markAsRead: true,
    ...overrides,
  };
}

const READY_FOLDERS: DiscoveryEntry = {
  status: 'ready',
  options: [
    { value: 'folder-1', label: 'Skipped' },
    { value: 'folder-2', label: 'Ticketed' },
  ],
  error: null,
};

const READY_LABELS: DiscoveryEntry = {
  status: 'ready',
  options: [
    { value: 'label-1', label: 'Programming' },
    { value: 'label-2', label: 'Νέα' },
  ],
  error: null,
};

const IDLE: DiscoveryEntry = { status: 'idle', options: [], error: null };

async function mount(
  modelValue: SkippedRule[],
  discovery: {
    folderDiscovery?: DiscoveryEntry;
    labelDiscovery?: DiscoveryEntry;
  } = {},
) {
  return mountSuspended(SkippedRuleList, {
    props: {
      modelValue,
      folderDiscovery: discovery.folderDiscovery ?? READY_FOLDERS,
      labelDiscovery: discovery.labelDiscovery ?? READY_LABELS,
    },
  });
}

function rows(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.findAll('[data-testid="rule-row"]');
}

function lastEmit(wrapper: Awaited<ReturnType<typeof mount>>): SkippedRule[] {
  const emitted = wrapper.emitted('update:modelValue');
  return (emitted?.at(-1)?.[0] ?? []) as SkippedRule[];
}

describe('SkippedRuleList — γραμμές', () => {
  it('χωρίς κανόνες εξηγεί ότι ισχύει η προεπιλεγμένη έκβαση αντί να δείχνει άδειο πίνακα', async () => {
    const wrapper = await mount([]);

    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.text()).toContain('Κανένας κανόνας');
    expect(wrapper.find('[data-testid="add-rule"]').exists()).toBe(true);
  });

  it('δείχνει μία γραμμή ανά κανόνα', async () => {
    const wrapper = await mount([
      rule(),
      rule({ key: 'scheduling', label: 'Προγραμματισμός', disposition: 'label' }),
    ]);

    expect(rows(wrapper)).toHaveLength(2);
  });

  it('η προσθήκη βάζει γραμμή με defaults στο τέλος — markAsRead: false', async () => {
    const wrapper = await mount([rule()]);

    await wrapper.find('[data-testid="add-rule"]').trigger('click');

    const next = lastEmit(wrapper);
    expect(next).toHaveLength(2);
    expect(next[0]?.key).toBe('advertising');
    expect(next[1]).toEqual({
      key: '',
      label: '',
      description: '',
      disposition: 'move',
      folderId: '',
      labelId: '',
      markAsRead: false,
    });
  });

  it('η αφαίρεση βγάζει τη σωστή γραμμή', async () => {
    const wrapper = await mount([
      rule(),
      rule({ key: 'scheduling', label: 'Προγραμματισμός' }),
    ]);

    await wrapper.findAll('[data-testid="remove-rule"]')[0]!.trigger('click');

    expect(lastEmit(wrapper).map((entry) => entry.key)).toEqual(['scheduling']);
  });

  it('στους 20 κανόνες η προσθήκη κλείνει, με το όριο του api γραμμένο', async () => {
    const many = Array.from({ length: 20 }, (_unused, index) =>
      rule({ key: `r${index}` }),
    );
    const wrapper = await mount(many);

    expect(
      wrapper.find('[data-testid="add-rule"]').attributes('disabled'),
    ).toBeDefined();
    expect(wrapper.text()).toContain('20 κανόνες');
  });
});

describe('SkippedRuleList — ορατότητα πεδίων-στόχων ανά disposition', () => {
  it('move δείχνει μόνο το πεδίο φακέλου', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })]);

    expect(wrapper.find('[data-testid="rule-folder-field"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-testid="rule-label-field"]').exists()).toBe(
      false,
    );
  });

  it('label δείχνει μόνο το πεδίο ετικέτας', async () => {
    const wrapper = await mount([rule({ disposition: 'label' })]);

    expect(wrapper.find('[data-testid="rule-folder-field"]').exists()).toBe(
      false,
    );
    expect(wrapper.find('[data-testid="rule-label-field"]').exists()).toBe(
      true,
    );
  });

  it('both δείχνει και τα δύο πεδία', async () => {
    const wrapper = await mount([rule({ disposition: 'both' })]);

    expect(wrapper.find('[data-testid="rule-folder-field"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-testid="rule-label-field"]').exists()).toBe(
      true,
    );
  });

  it('αλλαγή disposition από το select ενημερώνει το emit', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })]);

    await wrapper.find('[data-testid="rule-disposition"]').trigger('click');
    const option = Array.from(
      document.querySelectorAll('[role="option"]'),
    ).find((element) => element.textContent?.includes('Ετικέτα, χωρίς μετακίνηση'));
    expect(option).toBeDefined();
    option!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(lastEmit(wrapper)[0]?.disposition).toBe('label');
  });
});

describe('SkippedRuleList — discovery φακέλων/ετικετών', () => {
  it('με λίστα φακέλων το πεδίο είναι επιλογή, όχι πληκτρολόγηση ID', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })]);

    expect(wrapper.find('[data-testid="rule-folder-select"]').exists()).toBe(
      true,
    );
    expect(
      wrapper.find('[data-testid="rule-folder-free-input"]').exists(),
    ).toBe(false);
  });

  it('αποτυχία discovery φακέλων δεν κλειδώνει τη γραμμή: ελεύθερη εισαγωγή με προειδοποίηση', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })], {
      folderDiscovery: {
        status: 'error',
        options: [],
        error: 'Το Zoho Mail δεν απάντησε (HTTP 401).',
      },
    });

    expect(
      wrapper.find('[data-testid="rule-folder-free-input"]').exists(),
    ).toBe(true);
    expect(wrapper.text()).toContain('Το Zoho Mail δεν απάντησε');
  });

  it('αποτυχία discovery ετικετών (γνωστό blocker του scope) δεν κλειδώνει τη γραμμή', async () => {
    const wrapper = await mount([rule({ disposition: 'label', labelId: '' })], {
      labelDiscovery: {
        status: 'error',
        options: [],
        error: 'Το Zoho Mail δεν απάντησε (HTTP 401). Λείπει scope.',
      },
    });

    const freeInput = wrapper.find('[data-testid="rule-label-free-input"]');
    expect(freeInput.exists()).toBe(true);
    expect(wrapper.text()).toContain('Λείπει scope');

    await freeInput.setValue('lbl-χειροκίνητο');

    expect(lastEmit(wrapper)[0]?.labelId).toBe('lbl-χειροκίνητο');
  });

  it('το κουμπί ανανέωσης φακέλων ζητά ρητά νέα λίστα', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })]);

    await wrapper.find('[data-testid="refresh-rule-folders"]').trigger('click');

    expect(wrapper.emitted('refresh-folders')).toHaveLength(1);
  });

  it('το κουμπί ανανέωσης ετικετών ζητά ρητά νέα λίστα', async () => {
    const wrapper = await mount([rule({ disposition: 'label', labelId: 'label-1' })]);

    await wrapper.find('[data-testid="refresh-rule-labels"]').trigger('click');

    expect(wrapper.emitted('refresh-labels')).toHaveLength(1);
  });

  it('όσο τρέχει η ανανέωση των φακέλων το select δεν γίνεται πεδίο κειμένου', async () => {
    const wrapper = await mount([rule({ disposition: 'move' })], {
      folderDiscovery: { status: 'loading', options: READY_FOLDERS.options, error: null },
    });

    expect(wrapper.find('[data-testid="rule-folder-select"]').exists()).toBe(
      true,
    );
  });
});

describe('SkippedRuleList — markAsRead', () => {
  it('ο διακόπτης «Σήμανση ως διαβασμένο» ενημερώνει το emit', async () => {
    const wrapper = await mount([rule({ markAsRead: false })]);

    await wrapper.find('[data-testid="rule-mark-as-read"]').trigger('click');

    expect(lastEmit(wrapper)[0]?.markAsRead).toBe(true);
  });
});

describe('SkippedRuleList — έλεγχοι με τα μηνύματα του api', () => {
  function errors(wrapper: Awaited<ReturnType<typeof mount>>): string {
    return wrapper
      .findAll('[data-testid="rule-error"]')
      .map((node) => node.text())
      .join(' | ');
  }

  it('δύο ίδια key δείχνουν το μήνυμα μοναδικότητας', async () => {
    const wrapper = await mount([rule(), rule({ folderId: 'folder-2' })]);

    expect(errors(wrapper)).toContain('τα key των κανόνων πρέπει να είναι μοναδικά');
  });

  it("key 'none' δείχνει το μήνυμα δεσμευμένης τιμής", async () => {
    const wrapper = await mount([rule({ key: 'none' })]);

    expect(errors(wrapper)).toContain('δεσμευμένο για το μοντέλο');
  });

  it('χωρίς όνομα το λέει', async () => {
    const wrapper = await mount([rule({ label: '' })]);

    expect(errors(wrapper)).toContain('το όνομα του κανόνα είναι υποχρεωτικό');
  });

  it('χωρίς περιγραφή το λέει', async () => {
    const wrapper = await mount([rule({ description: '' })]);

    expect(errors(wrapper)).toContain(
      'η περιγραφή του κανόνα είναι υποχρεωτική',
    );
  });

  it('disposition move χωρίς folderId ζητά φάκελο', async () => {
    const wrapper = await mount([rule({ disposition: 'move', folderId: '' })]);

    expect(errors(wrapper)).toContain('χρειάζεται φάκελο');
  });

  it('disposition label χωρίς labelId ζητά ετικέτα', async () => {
    const wrapper = await mount([
      rule({ disposition: 'label', folderId: '', labelId: '' }),
    ]);

    expect(errors(wrapper)).toContain('χρειάζεται ετικέτα');
  });

  it('σωστά συμπληρωμένη γραμμή δεν δείχνει κανένα σφάλμα', async () => {
    const wrapper = await mount([
      rule({ disposition: 'both', folderId: 'folder-1', labelId: 'label-1' }),
    ]);

    expect(wrapper.findAll('[data-testid="rule-error"]')).toHaveLength(0);
  });
});
