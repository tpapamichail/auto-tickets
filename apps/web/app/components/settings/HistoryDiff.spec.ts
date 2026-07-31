import type { SettingControl, SettingsChangeEntry } from '@auto-tickets/shared';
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
  props: { change: SettingsChangeEntry; control?: SettingControl },
) {
  return mountSuspended(HistoryDiff, { props });
}

const dispositionControl: SettingControl = {
  type: 'choice',
  options: [
    { value: 'move', label: 'Μετακίνηση σε φάκελο' },
    { value: 'label', label: 'Ετικέτα, χωρίς μετακίνηση' },
    { value: 'both', label: 'Και τα δύο' },
  ],
};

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
      control: { type: 'boolean' },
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
      control: { type: 'string-list' },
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
      control: { type: 'string-list' },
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
      control: { type: 'string-list' },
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
      control: { type: 'department-mapping-list' },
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
      control: { type: 'department-mapping-list' },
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
      control: { type: 'department-mapping-list' },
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
      control: { type: 'department-mapping-list' },
    });

    expect(wrapper.find('[data-testid="department-diff-empty"]').exists()).toBe(
      true,
    );
  });
});

describe('HistoryDiff — priority-mapping-list (D31)', () => {
  const urgent = {
    key: 'urgent',
    label: 'Επείγον',
    description: 'Ο πελάτης έχει σταματήσει να δουλεύει.',
    zohoPriority: 'High',
  };
  const normal = {
    key: 'normal',
    label: 'Κανονικό',
    description: 'Ό,τι δεν είναι επείγον.',
    zohoPriority: 'Normal',
  };

  it('νέα προτεραιότητα εμφανίζεται ως προσθήκη, με το label της', async () => {
    const wrapper = await mount({
      change: change({
        key: 'ρύθμιση-με-λίστα-προτεραιοτήτων',
        from: [urgent],
        to: [urgent, normal],
      }),
      control: { type: 'priority-mapping-list' },
    });

    expect(wrapper.text()).toContain('Κανονικό');
    expect(wrapper.text()).toContain('νέα προτεραιότητα');
  });

  it('προτεραιότητα που έφυγε εμφανίζεται ως διαγραμμένη', async () => {
    const wrapper = await mount({
      change: change({
        key: 'ρύθμιση-με-λίστα-προτεραιοτήτων',
        from: [urgent, normal],
        to: [urgent],
      }),
      control: { type: 'priority-mapping-list' },
    });

    expect(wrapper.text()).toContain('διαγράφηκε');
  });

  it('αλλαγή της τιμής του Desk με ίδιο key δείχνει παλιά → νέα τιμή', async () => {
    const wrapper = await mount({
      change: change({
        key: 'ρύθμιση-με-λίστα-προτεραιοτήτων',
        from: [urgent],
        to: [{ ...urgent, zohoPriority: 'Urgent' }],
      }),
      control: { type: 'priority-mapping-list' },
    });

    expect(wrapper.text()).toContain('High');
    expect(wrapper.text()).toContain('Urgent');
  });

  it('χωρίς καμία αλλαγή πεδίων δείχνει φιλικό μήνυμα', async () => {
    const wrapper = await mount({
      change: change({
        key: 'ρύθμιση-με-λίστα-προτεραιοτήτων',
        from: [urgent],
        to: [{ ...urgent }],
      }),
      control: { type: 'priority-mapping-list' },
    });

    expect(wrapper.find('[data-testid="priority-diff-empty"]').exists()).toBe(
      true,
    );
  });

  /**
   * Η κενή λίστα σημαίνει «όπως πριν» (D13 ως προεπιλογή) — το ιστορικό το
   * λέει με το ίδιο `EMPTY_VALUE` κάθε άλλης κενής λίστας, όχι με άδεια σειρά.
   */
  it('σβήσιμο ολόκληρης της λίστας δείχνει ότι δεν έμεινε καμία γραμμή', async () => {
    const wrapper = await mount({
      change: change({
        key: 'ρύθμιση-με-λίστα-προτεραιοτήτων',
        from: [urgent],
        to: [],
      }),
      control: { type: 'priority-mapping-list' },
    });

    expect(wrapper.text()).toContain('Επείγον');
    expect(wrapper.text()).toContain('διαγράφηκε');
  });
});

describe('HistoryDiff — skipped-rule-list (D28)', () => {
  const advertising = {
    key: 'advertising',
    label: 'Διαφημιστικά',
    description: 'Newsletters.',
    disposition: 'move',
    folderId: 'f1',
    markAsRead: true,
  };
  const scheduling = {
    key: 'scheduling',
    label: 'Προγραμματισμός',
    description: 'Ενημερώσεις προγραμματισμού.',
    disposition: 'label',
    labelId: 'l1',
    markAsRead: false,
  };

  it('νέος κανόνας εμφανίζεται ως προσθήκη', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoMailSkippedRules',
        from: [advertising],
        to: [advertising, scheduling],
      }),
      control: { type: 'skipped-rule-list' },
    });

    expect(wrapper.text()).toContain('Προγραμματισμός');
    expect(wrapper.text()).toContain('νέος κανόνας');
  });

  it('κανόνας που έφυγε εμφανίζεται ως διαγραμμένος', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoMailSkippedRules',
        from: [advertising, scheduling],
        to: [advertising],
      }),
      control: { type: 'skipped-rule-list' },
    });

    expect(wrapper.text()).toContain('διαγράφηκε');
  });

  it('αλλαγή disposition με ίδιο key δείχνει το πεδίο που άλλαξε', async () => {
    const changed = { ...advertising, disposition: 'both', labelId: 'l2' };
    const wrapper = await mount({
      change: change({
        key: 'zohoMailSkippedRules',
        from: [advertising],
        to: [changed],
      }),
      control: { type: 'skipped-rule-list' },
    });

    expect(wrapper.text()).toContain('disposition');
    expect(wrapper.text()).toContain('move');
    expect(wrapper.text()).toContain('both');
  });

  it('χωρίς καμία αλλαγή πεδίων δείχνει φιλικό μήνυμα', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoMailSkippedRules',
        from: [advertising],
        to: [{ ...advertising }],
      }),
      control: { type: 'skipped-rule-list' },
    });

    expect(
      wrapper.find('[data-testid="skipped-rule-diff-empty"]').exists(),
    ).toBe(true);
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

describe('HistoryDiff — choice (D24)', () => {
  it('αλλαγή move → label αποδίδεται με τα δύο ελληνικά, όχι τις ωμές τιμές', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoMailReviewDisposition',
        from: 'move',
        to: 'label',
      }),
      control: dispositionControl,
    });

    expect(wrapper.text()).toContain('Μετακίνηση σε φάκελο');
    expect(wrapper.text()).toContain('Ετικέτα, χωρίς μετακίνηση');
    expect(wrapper.text()).not.toContain('move');
    expect(wrapper.text()).not.toContain('label');
  });

  it('Αρχικοποίηση δείχνει επίσης το ελληνικό, όχι την ωμή τιμή', async () => {
    const wrapper = await mount({
      change: change({
        key: 'zohoMailReviewDisposition',
        from: 'move',
        to: 'both',
        fromSource: 'default',
      }),
      control: dispositionControl,
    });

    expect(wrapper.find('[data-testid="initialization-badge"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toContain('Και τα δύο');
    expect(wrapper.text()).toContain('Μετακίνηση σε φάκελο');
  });
});
