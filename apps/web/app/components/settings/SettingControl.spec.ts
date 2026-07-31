import type { SettingsFormField } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import type { DiscoveryEntry } from '~/stores/discovery';
import SettingControl from './SettingControl.vue';

function field(overrides: Partial<SettingsFormField> = {}): SettingsFormField {
  return {
    key: 'openRouterAppTitle',
    label: 'Όνομα εφαρμογής',
    group: 'openRouter',
    control: { type: 'text' },
    env: 'OPENROUTER_APP_TITLE',
    required: false,
    restartRequired: false,
    ...overrides,
  } as SettingsFormField;
}

const IDLE: DiscoveryEntry = { status: 'idle', options: [], error: null };

async function mount(
  overrides: Partial<SettingsFormField>,
  modelValue: unknown = '',
  extra: {
    errors?: string[];
    discovery?: DiscoveryEntry;
    labelDiscovery?: DiscoveryEntry;
  } = {},
) {
  return mountSuspended(SettingControl, {
    props: {
      field: field(overrides),
      modelValue,
      errors: extra.errors ?? [],
      discovery: extra.discovery ?? IDLE,
      labelDiscovery: extra.labelDiscovery,
    },
  });
}

describe('SettingControl — dispatch ανά τύπο', () => {
  it('text → πεδίο κειμένου', async () => {
    const wrapper = await mount({ control: { type: 'text' } }, 'zoho-triage');

    expect(wrapper.find('[data-testid="control-text"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="control-number"]').exists()).toBe(false);
  });

  it('number → αριθμητικό πεδίο, με τα όρια του schema', async () => {
    const wrapper = await mount(
      {
        key: 'llmSupportConfidenceThreshold',
        control: { type: 'number', min: 0, max: 1, step: 0.05 },
      },
      0.75,
    );

    const control = wrapper.find('[data-testid="control-number"]');
    expect(control.exists()).toBe(true);
    // Τα όρια του schema φτάνουν μέχρι το DOM — δεν μένουν διακοσμητικά prop.
    expect(control.attributes('aria-valuemin')).toBe('0');
    expect(control.attributes('aria-valuemax')).toBe('1');
    expect(control.attributes('aria-valuenow')).toBe('0.75');
  });

  it('boolean → διακόπτης', async () => {
    const wrapper = await mount(
      { key: 'shadowMode', control: { type: 'boolean' } },
      true,
    );

    expect(wrapper.find('[data-testid="control-boolean"]').exists()).toBe(true);
  });

  it('string-list → tags, όχι πεδίο με κόμματα', async () => {
    const wrapper = await mount(
      { key: 'blockedDomains', control: { type: 'string-list' } },
      ['spam.example'],
    );

    expect(wrapper.find('[data-testid="control-string-list"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('spam.example');
  });

  it('department-mapping-list → ο πίνακας τμημάτων', async () => {
    const wrapper = await mount(
      {
        key: 'zohoDeskDepartments',
        control: { type: 'department-mapping-list' },
      },
      [],
    );

    expect(
      wrapper.find('[data-testid="control-department-mapping-list"]').exists(),
    ).toBe(true);
  });

  /**
   * D31: το control δένει στον **τύπο**, όχι στο κλειδί — καμία ρύθμιση δεν
   * αναφέρεται με το όνομά της στο web.
   */
  it('priority-mapping-list → ο πίνακας προτεραιοτήτων, ακόμη και με κλειδί άσχετο με προτεραιότητες', async () => {
    const wrapper = await mount(
      { key: 'openRouterAppTitle', control: { type: 'priority-mapping-list' } },
      [],
    );

    expect(
      wrapper.find('[data-testid="control-priority-mapping-list"]').exists(),
    ).toBe(true);
  });

  it('priority-mapping-list περνά τις τιμές του org στο "discovery" της γραμμής', async () => {
    const wrapper = await mount(
      { key: 'openRouterAppTitle', control: { type: 'priority-mapping-list' } },
      [
        {
          key: 'urgent',
          label: 'Επείγον',
          description: 'Ο πελάτης έχει σταματήσει να δουλεύει.',
          zohoPriority: 'High',
        },
      ],
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'High', label: 'High' }],
          error: null,
        },
      },
    );

    expect(wrapper.find('[data-testid="priority-select"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="priority-free-input"]').exists()).toBe(
      false,
    );
  });

  it('skipped-rule-list → η λίστα κανόνων τακτοποίησης (D28)', async () => {
    const wrapper = await mount(
      { key: 'zohoMailSkippedRules', control: { type: 'skipped-rule-list' } },
      [],
    );

    expect(
      wrapper.find('[data-testid="control-skipped-rule-list"]').exists(),
    ).toBe(true);
  });

  it('skipped-rule-list περνά τη λίστα φακέλων στο "discovery" και την ξεχωριστή λίστα ετικετών στο "labelDiscovery"', async () => {
    const wrapper = await mount(
      {
        key: 'zohoMailSkippedRules',
        control: { type: 'skipped-rule-list' },
      },
      [
        {
          key: 'advertising',
          label: 'Διαφημιστικά',
          description: 'Newsletters.',
          disposition: 'both',
          folderId: 'folder-1',
          labelId: 'label-1',
          markAsRead: false,
        },
      ],
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'folder-1', label: 'Skipped' }],
          error: null,
        },
        labelDiscovery: {
          status: 'ready',
          options: [{ value: 'label-1', label: 'Programming' }],
          error: null,
        },
      },
    );

    expect(wrapper.find('[data-testid="rule-folder-select"]').text()).toContain(
      'Skipped',
    );
    expect(wrapper.find('[data-testid="rule-label-select"]').text()).toContain(
      'Programming',
    );
  });

  it('select με έτοιμη λίστα discovery → επιλογή, όχι πληκτρολόγηση', async () => {
    const wrapper = await mount(
      { key: 'openRouterModel', control: { type: 'model-select' } },
      'a/b',
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'a/b', label: 'Καλό' }],
          error: null,
        },
      },
    );

    expect(wrapper.find('[data-testid="control-select"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="control-select-free"]').exists()).toBe(
      false,
    );
  });

  it('αποθηκευμένη τιμή που λείπει από τη λίστα δεν εξαφανίζεται — το πεδίο δεν φαίνεται κενό', async () => {
    const wrapper = await mount(
      { key: 'openRouterModel', control: { type: 'model-select' } },
      'παλιό/μοντέλο',
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'a/b', label: 'Καλό' }],
          error: null,
        },
      },
    );

    expect(wrapper.find('[data-testid="control-select"]').text()).toContain(
      'παλιό/μοντέλο',
    );
  });

  it('αποτυχία discovery δεν κλειδώνει το πεδίο: ελεύθερη εισαγωγή με προειδοποίηση', async () => {
    const wrapper = await mount(
      { key: 'openRouterModel', control: { type: 'model-select' } },
      'a/b',
      {
        discovery: {
          status: 'error',
          options: [],
          error: 'Το OpenRouter δεν απάντησε (HTTP 401).',
        },
      },
    );

    expect(wrapper.find('[data-testid="control-select-free"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('Το OpenRouter δεν απάντησε');
  });

  it('label-select με έτοιμη λίστα discovery → επιλογή, όχι πληκτρολόγηση', async () => {
    const wrapper = await mount(
      { key: 'zohoMailReviewLabelId', control: { type: 'label-select' } },
      'lbl-1',
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'lbl-1', label: 'NEEDS_REVIEW' }],
          error: null,
        },
      },
    );

    expect(wrapper.find('[data-testid="control-select"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="control-select-free"]').exists()).toBe(
      false,
    );
  });

  it('label-select όταν το discovery αποτυγχάνει (D24: λείπει scope) → ελεύθερη εισαγωγή, με μήνυμα, και η τιμή αποθηκεύεται', async () => {
    const wrapper = await mount(
      { key: 'zohoMailReviewLabelId', control: { type: 'label-select' } },
      '',
      {
        discovery: {
          status: 'error',
          options: [],
          error: 'Το Zoho Mail δεν απάντησε (HTTP 401). Έλεγξε τα credentials.',
        },
      },
    );

    const freeInput = wrapper.find('[data-testid="control-select-free"]');
    expect(freeInput.exists()).toBe(true);
    expect(wrapper.text()).toContain('Το Zoho Mail δεν απάντησε');

    await freeInput.setValue('lbl-χειροκίνητο');

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      'lbl-χειροκίνητο',
    ]);
  });

  it('choice → select με ακριβώς τις επιλογές του control.options, αγνοεί το discovery', async () => {
    const wrapper = await mount(
      {
        key: 'zohoMailReviewDisposition',
        control: {
          type: 'choice',
          options: [
            { value: 'move', label: 'Μετακίνηση σε φάκελο' },
            { value: 'label', label: 'Ετικέτα' },
            { value: 'both', label: 'Και τα δύο' },
          ],
        },
      },
      'label',
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'label', label: 'ΞΕΝΗ ΕΤΙΚΕΤΑ ΑΠΟ DISCOVERY' }],
          error: null,
        },
      },
    );

    const choice = wrapper.find('[data-testid="control-choice"]');
    expect(choice.exists()).toBe(true);
    // Δείχνει το label του option, ποτέ την ωμή τιμή.
    expect(choice.text()).toContain('Ετικέτα');
    expect(choice.text()).not.toContain('ΞΕΝΗ ΕΤΙΚΕΤΑ ΑΠΟ DISCOVERY');

    // Κανένα από τα κομμάτια του γενικού discovery select.
    expect(wrapper.find('[data-testid="control-select"]').exists()).toBe(
      false,
    );
    expect(
      wrapper.find('[data-testid="control-select-free"]').exists(),
    ).toBe(false);
    expect(wrapper.find('[data-testid="control-refresh"]').exists()).toBe(
      false,
    );
  });

  it('choice δεν δείχνει ποτέ το μήνυμα σφάλματος discovery — δεν έχει discovery να αποτύχει', async () => {
    const wrapper = await mount(
      {
        control: {
          type: 'choice',
          options: [{ value: 'move', label: 'Μετακίνηση' }],
        },
      },
      'move',
      {
        discovery: {
          status: 'error',
          options: [],
          error: 'ΚΑΤΙ ΠΟΥ ΔΕΝ ΠΡΕΠΕΙ ΝΑ ΦΑΝΕΙ',
        },
      },
    );

    expect(wrapper.text()).not.toContain('ΚΑΤΙ ΠΟΥ ΔΕΝ ΠΡΕΠΕΙ ΝΑ ΦΑΝΕΙ');
  });

  it('η επιλογή στο choice ενημερώνει το draft (v-model)', async () => {
    const wrapper = await mount(
      {
        control: {
          type: 'choice',
          options: [
            { value: 'move', label: 'Μετακίνηση' },
            { value: 'label', label: 'Ετικέτα' },
            { value: 'both', label: 'Και τα δύο' },
          ],
        },
      },
      'move',
    );

    await wrapper.find('[data-testid="control-choice"]').trigger('click');
    await nextTick();

    const option = Array.from(document.querySelectorAll('[role="option"]')).find(
      (element) => element.textContent?.includes('Ετικέτα'),
    );
    expect(option).toBeDefined();
    option!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['label']);
  });

  it('το κουμπί ανανέωσης ζητά ρητά νέα λίστα από το Zoho/OpenRouter', async () => {
    const wrapper = await mount(
      { key: 'openRouterModel', control: { type: 'model-select' } },
      'a/b',
      {
        discovery: {
          status: 'ready',
          options: [{ value: 'a/b', label: 'Καλό' }],
          error: null,
        },
      },
    );

    await wrapper.find('[data-testid="control-refresh"]').trigger('click');

    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });
});

describe('SettingControl — τι λέει γύρω από το control', () => {
  it('δείχνει την ετικέτα και τη βοήθεια του schema, χωρίς να τις εφευρίσκει', async () => {
    const wrapper = await mount({
      label: 'Shadow mode',
      help: 'Καταγράφει αποφάσεις χωρίς να δημιουργεί tickets.',
    });

    expect(wrapper.text()).toContain('Shadow mode');
    expect(wrapper.text()).toContain(
      'Καταγράφει αποφάσεις χωρίς να δημιουργεί tickets.',
    );
  });

  it('υποχρεωτική ρύθμιση χωρίς τιμή σημαδεύεται — αυτή κρατά το σύστημα αρύθμιστο', async () => {
    const wrapper = await mount(
      { key: 'zohoMailAccountId', required: true },
      '',
    );

    expect(wrapper.find('[data-testid="control-missing"]').exists()).toBe(true);
  });

  it('υποχρεωτική ρύθμιση με τιμή δεν σημαδεύεται', async () => {
    const wrapper = await mount(
      { key: 'zohoMailAccountId', required: true },
      '12345',
    );

    expect(wrapper.find('[data-testid="control-missing"]').exists()).toBe(false);
  });

  it('ρύθμιση που δεν πιάνει χωρίς restart το δηλώνει', async () => {
    const wrapper = await mount({
      key: 'zohoVerifyFoldersOnBoot',
      control: { type: 'boolean' },
      restartRequired: true,
    });

    expect(wrapper.text()).toContain('επανεκκίνηση');
  });

  it('τα σφάλματα του api κάθονται πάνω στο πεδίο, με το κείμενό τους', async () => {
    const wrapper = await mount({ key: 'openRouterModel' }, 'c/d', {
      errors: ['Το μοντέλο δεν υποστηρίζει structured_outputs.'],
    });

    expect(wrapper.find('[data-testid="control-error"]').text()).toContain(
      'structured_outputs',
    );
  });

  it('η αλλαγή κειμένου φτάνει προς τα πάνω', async () => {
    const wrapper = await mount({ control: { type: 'text' } }, 'παλιό');

    await wrapper.find('input').setValue('νέο');

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['νέο']);
  });
});
