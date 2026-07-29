import type { SettingsChangeEntry } from '@auto-sales/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import HistoryDiff from './HistoryDiff.vue';

function change(overrides: Partial<SettingsChangeEntry> = {}): SettingsChangeEntry {
  return {
    key: 'pollPageSize',
    from: 25,
    to: 30,
    fromSource: 'db',
    ...overrides,
  };
}

async function mount(
  props: { change: SettingsChangeEntry; controlType?: string },
) {
  return mountSuspended(HistoryDiff, { props });
}

describe('HistoryDiff — πρωτόγονες τιμές', () => {
  it('αλλαγή με fromSource "db" δείχνει παλιό → νέο, χωρίς σημείωση αρχικοποίησης', async () => {
    const wrapper = await mount({ change: change({ from: 25, to: 30 }) });

    expect(wrapper.text()).toContain('25');
    expect(wrapper.text()).toContain('30');
    expect(wrapper.find('[data-testid="initialization-badge"]').exists()).toBe(
      false,
    );
  });

  it('boolean: false → true δείχνει όχι → ναι', async () => {
    const wrapper = await mount({
      change: change({ from: false, to: true }),
      controlType: 'boolean',
    });

    expect(wrapper.text()).toContain('όχι');
    expect(wrapper.text()).toContain('ναι');
  });

  it('fromSource διαφορετικό από "db" δείχνει «αρχικοποίηση», όχι σαν αλλαγή (T35)', async () => {
    const wrapper = await mount({
      change: change({ from: 50, to: 25, fromSource: 'env' }),
    });

    expect(wrapper.find('[data-testid="initialization-badge"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('25');
    expect(wrapper.text()).toContain('.env');
  });

  it('fromSource "default" λέει προεπιλογή αντί για .env', async () => {
    const wrapper = await mount({
      change: change({ from: null, to: 5, fromSource: 'default' }),
    });

    expect(wrapper.text()).toContain('προεπιλογή');
  });
});

describe('HistoryDiff — string-list', () => {
  it('δείχνει τι προστέθηκε και τι αφαιρέθηκε', async () => {
    const wrapper = await mount({
      change: change({
        key: 'blockedDomains',
        from: ['spam.example'],
        to: ['spam.example', 'ads.example'],
      }),
      controlType: 'string-list',
    });

    expect(wrapper.text()).toContain('προστέθηκαν');
    expect(wrapper.text()).toContain('ads.example');
    expect(wrapper.text()).not.toContain('αφαιρέθηκαν');
  });

  it('δείχνει τι αφαιρέθηκε', async () => {
    const wrapper = await mount({
      change: change({
        key: 'blockedDomains',
        from: ['spam.example', 'ads.example'],
        to: ['spam.example'],
      }),
      controlType: 'string-list',
    });

    expect(wrapper.text()).toContain('αφαιρέθηκαν');
    expect(wrapper.text()).toContain('ads.example');
  });

  it('ίδια λίστα δείχνει φιλικό μήνυμα αντί για κενό', async () => {
    const wrapper = await mount({
      change: change({
        key: 'blockedDomains',
        from: ['spam.example'],
        to: ['spam.example'],
      }),
      controlType: 'string-list',
    });

    expect(wrapper.find('[data-testid="list-diff-empty"]').exists()).toBe(true);
  });
});

describe('HistoryDiff — department-mapping-list', () => {
  const sales = {
    key: 'sales',
    label: 'Πωλήσεις',
    description: 'Ερωτήσεις πώλησης.',
    zohoDepartmentId: 'd1',
  };
  const support = {
    key: 'support',
    label: 'Υποστήριξη',
    description: 'Τεχνικά αιτήματα.',
    zohoDepartmentId: 'd2',
  };

  it('νέο τμήμα εμφανίζεται ως προσθήκη', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoDeskDepartments',
        from: [sales],
        to: [sales, support],
      }),
      controlType: 'department-mapping-list',
    });

    expect(wrapper.text()).toContain('Υποστήριξη');
    expect(wrapper.text()).toContain('νέο τμήμα');
  });

  it('τμήμα που έφυγε εμφανίζεται ως διαγραμμένο', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoDeskDepartments',
        from: [sales, support],
        to: [sales],
      }),
      controlType: 'department-mapping-list',
    });

    expect(wrapper.text()).toContain('διαγράφηκε');
  });

  it('μετονομασία label με ίδιο key δείχνει το παλιό και το νέο όνομα', async () => {
    const renamed = { ...sales, label: 'Τμήμα Πωλήσεων' };
    const wrapper = await mount({
      change: change({
        key: 'zohoDeskDepartments',
        from: [sales],
        to: [renamed],
      }),
      controlType: 'department-mapping-list',
    });

    expect(wrapper.text()).toContain('Πωλήσεις');
    expect(wrapper.text()).toContain('Τμήμα Πωλήσεων');
  });

  it('χωρίς καμία αλλαγή πεδίων δείχνει φιλικό μήνυμα', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoDeskDepartments',
        from: [sales],
        to: [{ ...sales }],
      }),
      controlType: 'department-mapping-list',
    });

    expect(wrapper.find('[data-testid="department-diff-empty"]').exists()).toBe(
      true,
    );
  });
});

describe('HistoryDiff — άλλο αντικείμενο', () => {
  it('δείχνει μορφοποιημένο JSON δίπλα-δίπλα', async () => {
    const wrapper = await mount({
      change: change({
        key: 'unknownObjectSetting',
        from: { a: 1 },
        to: { a: 2 },
      }),
    });

    expect(wrapper.text()).toContain('"a": 1');
    expect(wrapper.text()).toContain('"a": 2');
  });
});
