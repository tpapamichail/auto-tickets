import type { SettingsFormField } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SettingsGroup from './SettingsGroup.vue';

function field(overrides: Partial<SettingsFormField>): SettingsFormField {
  return {
    key: 'zohoMailInboxFolderId',
    label: 'Φάκελος εισερχομένων',
    group: 'zohoMail',
    control: { type: 'folder-select' },
    env: 'ZOHO_MAIL_INBOX_FOLDER_ID',
    required: true,
    restartRequired: false,
    ...overrides,
  } as SettingsFormField;
}

interface FetchOptions {
  query?: Record<string, string>;
}

function stubFetch(
  handler: (url: string, options?: FetchOptions) => Promise<unknown>,
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(handler);
  vi.stubGlobal('$fetch', mock);
  return mock;
}

async function mount(
  fields: SettingsFormField[],
  values: Record<string, unknown>,
) {
  return mountSuspended(SettingsGroup, {
    props: {
      group: { key: 'zohoMail', label: 'Zoho Mail' },
      fields,
      values,
      errors: {},
    },
  });
}

describe('SettingsGroup', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('δείχνει την ετικέτα της ομάδας και ένα control ανά πεδίο', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({}),
        field({
          key: 'zohoVerifyFoldersOnBoot',
          label: 'Έλεγχος φακέλων στο boot',
          control: { type: 'boolean' },
          required: false,
        }),
      ],
      {},
    );

    expect(wrapper.text()).toContain('Zoho Mail');
    expect(wrapper.text()).toContain('Φάκελος εισερχομένων');
    expect(wrapper.text()).toContain('Έλεγχος φακέλων στο boot');
  });

  it('ζητά τους φακέλους του λογαριασμού που δείχνει η φόρμα — όχι «όλους»', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount([field({})], { zohoMailAccountId: 'acc-1' });

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/folders', {
      query: { accountId: 'acc-1' },
    });
  });

  it('χωρίς επιλεγμένο λογαριασμό δεν ζητά φακέλους — δεν υπάρχει ερώτηση να γίνει', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount([field({})], {});

    expect(mock).not.toHaveBeenCalled();
  });

  it('οι ετικέτες ζητούνται για τον λογαριασμό που δείχνει η φόρμα — ίδιος γονέας με τους φακέλους (D24)', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoMailReviewLabelId',
          label: 'Ετικέτα για NEEDS_REVIEW',
          control: { type: 'label-select' },
          required: false,
        }),
      ],
      { zohoMailAccountId: 'acc-1' },
    );

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/labels', {
      query: { accountId: 'acc-1' },
    });
  });

  it('χωρίς επιλεγμένο λογαριασμό δεν ζητά καθόλου ετικέτες', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoMailReviewLabelId',
          label: 'Ετικέτα για NEEDS_REVIEW',
          control: { type: 'label-select' },
          required: false,
        }),
      ],
      {},
    );

    expect(mock).not.toHaveBeenCalled();
  });

  it('το "choice" δεν είναι discovery source — καμία κλήση για αυτό', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoMailReviewDisposition',
          label: 'Έκβαση για NEEDS_REVIEW',
          control: {
            type: 'choice',
            options: [
              { value: 'move', label: 'Μετακίνηση' },
              { value: 'label', label: 'Ετικέτα' },
              { value: 'both', label: 'Και τα δύο' },
            ],
          },
          required: false,
        }),
      ],
      {},
    );

    expect(mock).not.toHaveBeenCalled();
  });

  it('η αντιστοίχιση τμημάτων παίρνει τη λίστα του επιλεγμένου οργανισμού', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoDeskDepartments',
          label: 'Αντιστοίχιση τμημάτων',
          group: 'zohoDesk',
          control: { type: 'department-mapping-list' },
          required: false,
        }),
      ],
      { zohoDeskOrgId: 'org-7' },
    );

    expect(mock).toHaveBeenCalledWith(
      '/api/admin/discovery/desk/departments',
      { query: { orgId: 'org-7' } },
    );
  });

  /**
   * Το `key` του πεδίου είναι επίτηδες άσχετο με προτεραιότητες: η πηγή
   * discovery προκύπτει από το `control.type`, ποτέ από το όνομα της ρύθμισης
   * — καμία ρύθμιση δεν αναφέρεται με το κλειδί της μέσα στο `apps/web`.
   */
  it('η αντιστοίχιση προτεραιοτήτων παίρνει το picklist του επιλεγμένου οργανισμού (D31)', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'openRouterAppTitle',
          label: 'Αντιστοίχιση προτεραιοτήτων',
          group: 'zohoDesk',
          control: { type: 'priority-mapping-list' },
          required: false,
        }),
      ],
      { zohoDeskOrgId: 'org-7' },
    );

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/desk/priorities', {
      query: { orgId: 'org-7' },
    });
  });

  it('χωρίς επιλεγμένο οργανισμό δεν ζητούνται προτεραιότητες', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'openRouterAppTitle',
          label: 'Αντιστοίχιση προτεραιοτήτων',
          group: 'zohoDesk',
          control: { type: 'priority-mapping-list' },
          required: false,
        }),
      ],
      {},
    );

    expect(mock).not.toHaveBeenCalled();
  });

  it('η λίστα κανόνων τακτοποίησης ζητά ταυτόχρονα φακέλους και ετικέτες για τον ίδιο λογαριασμό (D28)', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoMailSkippedRules',
          label: 'Κανόνες τακτοποίησης όσων παραλείφθηκαν',
          control: { type: 'skipped-rule-list' },
          required: false,
        }),
      ],
      { zohoMailAccountId: 'acc-skipped-rules' },
    );

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/folders', {
      query: { accountId: 'acc-skipped-rules' },
    });
    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/labels', {
      query: { accountId: 'acc-skipped-rules' },
    });
  });

  it('χωρίς επιλεγμένο λογαριασμό η λίστα κανόνων δεν ζητά ούτε φακέλους ούτε ετικέτες', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    await mount(
      [
        field({
          key: 'zohoMailSkippedRules',
          label: 'Κανόνες τακτοποίησης όσων παραλείφθηκαν',
          control: { type: 'skipped-rule-list' },
          required: false,
        }),
      ],
      {},
    );

    expect(mock).not.toHaveBeenCalled();
  });

  it('η αλλαγή ενός πεδίου φτάνει προς τα πάνω με το κλειδί του', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({
          key: 'openRouterAppTitle',
          label: 'Όνομα εφαρμογής',
          control: { type: 'text' },
          required: false,
        }),
      ],
      { openRouterAppTitle: 'παλιό' },
    );

    await wrapper.find('input').setValue('νέο');

    expect(wrapper.emitted('update')?.at(-1)).toEqual([
      'openRouterAppTitle',
      'νέο',
    ]);
  });
});

/**
 * D24: οι τρεις εκβάσεις δίνουν τρεις όμοιες τριάδες πεδίων. Η ομαδοποίηση
 * έρχεται από το `section` του schema — το component δεν ξέρει κανένα κλειδί
 * με το όνομά του, ούτε ποιες ομάδες έχουν υποενότητες.
 */
describe('SettingsGroup — υποενότητες', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sections(wrapper: { findAll: (selector: string) => unknown[] }) {
    return (
      wrapper.findAll('[data-testid="settings-section"]') as {
        text: () => string;
      }[]
    ).map((heading) => heading.text());
  }

  const reviewDisposition = () =>
    field({
      key: 'zohoMailReviewDisposition',
      label: 'Τι γίνεται με όσα χρειάζονται έλεγχο',
      section: 'Όσα χρειάζονται έλεγχο',
      control: {
        type: 'choice',
        options: [{ value: 'move', label: 'Μετακίνηση' }],
      },
      required: false,
    });

  const reviewLabel = () =>
    field({
      key: 'zohoMailReviewLabelId',
      label: 'Ετικέτα ανθρώπινου ελέγχου',
      section: 'Όσα χρειάζονται έλεγχο',
      control: { type: 'label-select' },
      required: false,
    });

  const ticketedDisposition = () =>
    field({
      key: 'zohoMailTicketedDisposition',
      label: 'Τι γίνεται με όσα έγιναν ticket',
      section: 'Όσα έγιναν ticket',
      control: {
        type: 'choice',
        options: [{ value: 'move', label: 'Μετακίνηση' }],
      },
      required: false,
    });

  it('δείχνει μία επικεφαλίδα ανά υποενότητα, με τη σειρά του schema', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({}),
        reviewDisposition(),
        reviewLabel(),
        ticketedDisposition(),
      ],
      {},
    );

    expect(sections(wrapper)).toEqual([
      'Όσα χρειάζονται έλεγχο',
      'Όσα έγιναν ticket',
    ]);
  });

  it('ομάδα χωρίς υποενότητες δεν αποκτά καμία επικεφαλίδα', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({}),
        field({
          key: 'zohoVerifyFoldersOnBoot',
          label: 'Έλεγχος φακέλων στο boot',
          control: { type: 'boolean' },
          required: false,
        }),
      ],
      {},
    );

    expect(sections(wrapper)).toEqual([]);
  });

  it('τα πεδία πριν από την πρώτη υποενότητα μένουν χωρίς επικεφαλίδα, πάνω από αυτήν', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount([field({}), reviewDisposition()], {});

    const text = wrapper.text();
    expect(text.indexOf('Φάκελος εισερχομένων')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Φάκελος εισερχομένων')).toBeLessThan(
      text.indexOf('Όσα χρειάζονται έλεγχο'),
    );
  });

  it('κρατά τη σειρά των πεδίων του schema μέσα και ανάμεσα στις υποενότητες', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({}),
        reviewDisposition(),
        reviewLabel(),
        ticketedDisposition(),
      ],
      {},
    );

    const text = wrapper.text();
    const order = [
      'Φάκελος εισερχομένων',
      'Όσα χρειάζονται έλεγχο',
      'Τι γίνεται με όσα χρειάζονται έλεγχο',
      'Ετικέτα ανθρώπινου ελέγχου',
      'Όσα έγιναν ticket',
      'Τι γίνεται με όσα έγιναν ticket',
    ].map((label) => text.indexOf(label));

    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((index) => index >= 0)).toBe(true);
  });

  it('η ίδια υποενότητα που ξαναεμφανίζεται μετά από άλλη ανοίγει δεύτερη επικεφαλίδα', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [reviewDisposition(), ticketedDisposition(), reviewLabel()],
      {},
    );

    expect(sections(wrapper)).toEqual([
      'Όσα χρειάζονται έλεγχο',
      'Όσα έγιναν ticket',
      'Όσα χρειάζονται έλεγχο',
    ]);
  });

  it('το discovery δουλεύει αναλλοίωτο για πεδίο μέσα σε υποενότητα', async () => {
    const mock = stubFetch(() => Promise.resolve([]));

    // Δικός του λογαριασμός: το discovery store επιβιώνει ανάμεσα στα mounts
    // του ίδιου αρχείου, οπότε ένα ήδη φορτωμένο `acc-1` δεν θα ξαναρωτούσε
    // (ίδιος λόγος με το `acc-skipped-rules` πιο πάνω).
    await mount([reviewLabel()], { zohoMailAccountId: 'acc-section' });

    expect(mock).toHaveBeenCalledWith('/api/admin/discovery/mail/labels', {
      query: { accountId: 'acc-section' },
    });
  });

  it('η αλλαγή πεδίου μέσα σε υποενότητα φτάνει προς τα πάνω με το κλειδί του', async () => {
    stubFetch(() => Promise.resolve([]));

    const wrapper = await mount(
      [
        field({
          key: 'zohoMailReviewFolderId',
          label: 'Φάκελος ανθρώπινου ελέγχου',
          section: 'Όσα χρειάζονται έλεγχο',
          control: { type: 'folder-select' },
          required: false,
        }),
      ],
      {},
    );

    await wrapper.find('input').setValue('folder-9');

    expect(wrapper.emitted('update')?.at(-1)).toEqual([
      'zohoMailReviewFolderId',
      'folder-9',
    ]);
  });
});
