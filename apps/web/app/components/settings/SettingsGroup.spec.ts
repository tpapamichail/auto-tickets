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
