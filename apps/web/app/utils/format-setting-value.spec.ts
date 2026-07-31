import type { SettingControl } from '@auto-tickets/shared';
import { describe, expect, it } from 'vitest';

import { EMPTY_VALUE } from './format';
import {
  diffDepartmentMappings,
  diffPriorityMappings,
  diffSkippedRules,
  diffStringList,
  formatChoice,
  formatPrimitive,
  formatSettingValue,
  shapeOf,
} from './format-setting-value';

const dispositionControl: SettingControl = {
  type: 'choice',
  options: [
    { value: 'move', label: 'Μετακίνηση σε φάκελο' },
    { value: 'label', label: 'Ετικέτα, χωρίς μετακίνηση' },
    { value: 'both', label: 'Και τα δύο' },
  ],
};

describe('formatPrimitive', () => {
  it('δείχνει string και number αυτούσια', () => {
    expect(formatPrimitive('demo org')).toBe('demo org');
    expect(formatPrimitive(25)).toBe('25');
  });

  it('το boolean γίνεται ναι/όχι', () => {
    expect(formatPrimitive(true)).toBe('ναι');
    expect(formatPrimitive(false)).toBe('όχι');
  });

  it('null/undefined/κενό string δείχνουν το EMPTY_VALUE — ποτέ "null" στην οθόνη', () => {
    expect(formatPrimitive(null)).toBe(EMPTY_VALUE);
    expect(formatPrimitive(undefined)).toBe(EMPTY_VALUE);
    expect(formatPrimitive('')).toBe(EMPTY_VALUE);
  });
});

describe('shapeOf', () => {
  it('control.type "string-list" δίνει πάντα string-list, ανεξάρτητα από την τιμή', () => {
    expect(shapeOf('string-list', ['a'])).toBe('string-list');
  });

  it('control.type "department-mapping-list" δίνει πάντα department-mapping-list', () => {
    expect(shapeOf('department-mapping-list', [])).toBe(
      'department-mapping-list',
    );
  });

  it('γνωστό control.type εκτός των δύο λιστών γίνεται primitive', () => {
    expect(shapeOf('text', 'κάτι')).toBe('primitive');
    expect(shapeOf('number', 25)).toBe('primitive');
    expect(shapeOf('boolean', true)).toBe('primitive');
    expect(shapeOf('account-select', 'acc-1')).toBe('primitive');
  });

  it('χωρίς control.type μαντεύει από πίνακα αντικειμένων τμημάτων', () => {
    expect(
      shapeOf(undefined, [
        { key: 'sales', label: 'Πωλήσεις', description: '', zohoDepartmentId: 'd1' },
      ]),
    ).toBe('department-mapping-list');
  });

  it('control.type "skipped-rule-list" δίνει πάντα skipped-rule-list', () => {
    expect(shapeOf('skipped-rule-list', [])).toBe('skipped-rule-list');
  });

  it('χωρίς control.type μαντεύει από πίνακα αντικειμένων κανόνων τακτοποίησης', () => {
    expect(
      shapeOf(undefined, [
        {
          key: 'advertising',
          label: 'Διαφημιστικά',
          description: '',
          disposition: 'move',
          markAsRead: true,
        },
      ]),
    ).toBe('skipped-rule-list');
  });

  it('control.type "priority-mapping-list" δίνει πάντα priority-mapping-list', () => {
    expect(shapeOf('priority-mapping-list', [])).toBe('priority-mapping-list');
  });

  it('χωρίς control.type μαντεύει από πίνακα αντικειμένων προτεραιοτήτων', () => {
    expect(
      shapeOf(undefined, [
        {
          key: 'urgent',
          label: 'Επείγον',
          description: '',
          zohoPriority: 'High',
        },
      ]),
    ).toBe('priority-mapping-list');
  });

  it('χωρίς control.type μαντεύει από πίνακα strings', () => {
    expect(shapeOf(undefined, ['spam.example'])).toBe('string-list');
  });

  it('χωρίς control.type μαντεύει "object" για απλό αντικείμενο', () => {
    expect(shapeOf(undefined, { a: 1 })).toBe('object');
  });

  it('χωρίς control.type μαντεύει "primitive" για ό,τι άλλο', () => {
    expect(shapeOf(undefined, 25)).toBe('primitive');
    expect(shapeOf(undefined, null)).toBe('primitive');
  });
});

describe('formatChoice', () => {
  it('δίνει το ελληνικό label της επιλογής', () => {
    expect(formatChoice('label', dispositionControl)).toBe(
      'Ετικέτα, χωρίς μετακίνηση',
    );
    expect(formatChoice('move', dispositionControl)).toBe('Μετακίνηση σε φάκελο');
  });

  it('τιμή εκτός options επιστρέφεται αυτούσια, όχι κενή', () => {
    expect(formatChoice('archived', dispositionControl)).toBe('archived');
  });

  it('χωρίς control η τιμή μένει ωμή', () => {
    expect(formatChoice('label', undefined)).toBe('label');
  });

  it('control άλλου τύπου δεν μεταφράζει την τιμή', () => {
    expect(formatChoice('label', { type: 'boolean' })).toBe('label');
  });

  it('null/undefined/κενό δείχνουν το EMPTY_VALUE όπως το formatPrimitive', () => {
    expect(formatChoice(null, dispositionControl)).toBe(EMPTY_VALUE);
    expect(formatChoice(undefined, dispositionControl)).toBe(EMPTY_VALUE);
  });
});

describe('formatSettingValue', () => {
  it('primitive: μορφοποιεί όπως το formatPrimitive', () => {
    expect(formatSettingValue(true, 'primitive')).toBe('ναι');
    expect(formatSettingValue(null, 'primitive')).toBe(EMPTY_VALUE);
  });

  it('primitive: control τύπου choice μεταφράζει την τιμή στο ελληνικό', () => {
    expect(
      formatSettingValue('label', 'primitive', dispositionControl),
    ).toBe('Ετικέτα, χωρίς μετακίνηση');
  });

  it('primitive: χωρίς control παραμένει ωμή τιμή (string-list/department παραμένουν ανεπηρέαστα)', () => {
    expect(formatSettingValue('acc-1', 'primitive')).toBe('acc-1');
  });

  it('string-list: ενωμένο με κόμμα, κενή λίστα → EMPTY_VALUE', () => {
    expect(formatSettingValue(['a', 'b'], 'string-list')).toBe('a, b');
    expect(formatSettingValue([], 'string-list')).toBe(EMPTY_VALUE);
    expect(formatSettingValue(undefined, 'string-list')).toBe(EMPTY_VALUE);
  });

  it('department-mapping-list: τα labels ενωμένα, κενή λίστα → EMPTY_VALUE', () => {
    expect(
      formatSettingValue(
        [
          { key: 'sales', label: 'Πωλήσεις', description: '', zohoDepartmentId: 'd1' },
          { key: 'support', label: 'Υποστήριξη', description: '', zohoDepartmentId: 'd2' },
        ],
        'department-mapping-list',
      ),
    ).toBe('Πωλήσεις, Υποστήριξη');
    expect(formatSettingValue([], 'department-mapping-list')).toBe(EMPTY_VALUE);
  });

  /**
   * D31: η κενή λίστα δεν είναι «καμία προτεραιότητα» αλλά «όπως πριν» — στη
   * σύνοψη διαβάζεται ως `EMPTY_VALUE`, ίδιο με κάθε άλλη κενή λίστα.
   */
  it('priority-mapping-list: τα labels ενωμένα, κενή λίστα → EMPTY_VALUE', () => {
    expect(
      formatSettingValue(
        [
          {
            key: 'urgent',
            label: 'Επείγον',
            description: '',
            zohoPriority: 'High',
          },
          {
            key: 'normal',
            label: 'Κανονικό',
            description: '',
            zohoPriority: 'Normal',
          },
        ],
        'priority-mapping-list',
      ),
    ).toBe('Επείγον, Κανονικό');
    expect(formatSettingValue([], 'priority-mapping-list')).toBe(EMPTY_VALUE);
    expect(formatSettingValue(undefined, 'priority-mapping-list')).toBe(
      EMPTY_VALUE,
    );
  });

  it('skipped-rule-list: τα labels ενωμένα, κενή λίστα → EMPTY_VALUE', () => {
    expect(
      formatSettingValue(
        [
          {
            key: 'advertising',
            label: 'Διαφημιστικά',
            description: '',
            disposition: 'move',
            folderId: 'f1',
            markAsRead: true,
          },
          {
            key: 'scheduling',
            label: 'Προγραμματισμός',
            description: '',
            disposition: 'label',
            labelId: 'l1',
            markAsRead: false,
          },
        ],
        'skipped-rule-list',
      ),
    ).toBe('Διαφημιστικά, Προγραμματισμός');
    expect(formatSettingValue([], 'skipped-rule-list')).toBe(EMPTY_VALUE);
  });

  it('object: μορφοποιημένο JSON', () => {
    expect(formatSettingValue({ a: 1 }, 'object')).toContain('"a": 1');
  });
});

describe('diffStringList', () => {
  it('τιμές που μπήκαν πάνε στο added', () => {
    expect(diffStringList(['a'], ['a', 'b'])).toEqual({
      added: ['b'],
      removed: [],
      unchanged: ['a'],
    });
  });

  it('τιμές που έφυγαν πάνε στο removed', () => {
    expect(diffStringList(['a', 'b'], ['a'])).toEqual({
      added: [],
      removed: ['b'],
      unchanged: ['a'],
    });
  });

  it('ίδια λίστα → κανένα added/removed', () => {
    expect(diffStringList(['a', 'b'], ['a', 'b'])).toEqual({
      added: [],
      removed: [],
      unchanged: ['a', 'b'],
    });
  });

  it('χωρίς προηγούμενη λίστα (πρώτη ρύθμιση) όλα είναι added', () => {
    expect(diffStringList(undefined, ['a', 'b'])).toEqual({
      added: ['a', 'b'],
      removed: [],
      unchanged: [],
    });
  });
});

describe('diffDepartmentMappings', () => {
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

  it('νέο key στο "to" που δεν υπήρχε στο "from" γίνεται added', () => {
    const result = diffDepartmentMappings([sales], [sales, support]);

    expect(result).toEqual([
      { key: 'support', status: 'added', label: 'Υποστήριξη', fieldChanges: [] },
    ]);
  });

  it('key που έλειπε από το "to" γίνεται removed', () => {
    const result = diffDepartmentMappings([sales, support], [sales]);

    expect(result).toEqual([
      { key: 'support', status: 'removed', label: 'Υποστήριξη', fieldChanges: [] },
    ]);
  });

  it('μετονομασία label με ίδιο key γίνεται changed, όχι remove+add', () => {
    const renamed = { ...sales, label: 'Τμήμα Πωλήσεων' };
    const result = diffDepartmentMappings([sales], [renamed]);

    expect(result).toEqual([
      {
        key: 'sales',
        status: 'changed',
        label: 'Τμήμα Πωλήσεων',
        fieldChanges: [
          { field: 'label', from: 'Πωλήσεις', to: 'Τμήμα Πωλήσεων' },
        ],
      },
    ]);
  });

  it('ίδιο key με ίδια πεδία δεν εμφανίζεται καθόλου στο diff', () => {
    const result = diffDepartmentMappings([sales], [{ ...sales }]);

    expect(result).toEqual([]);
  });

  it('αλλαγή zohoDepartmentId αναφέρεται ως ξεχωριστό field change', () => {
    const moved = { ...sales, zohoDepartmentId: 'd9' };
    const result = diffDepartmentMappings([sales], [moved]);

    expect(result[0]?.fieldChanges).toEqual([
      { field: 'zohoDepartmentId', from: 'd1', to: 'd9' },
    ]);
  });
});

describe('diffPriorityMappings (D31)', () => {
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

  it('νέο key στο "to" που δεν υπήρχε στο "from" γίνεται added', () => {
    const result = diffPriorityMappings([urgent], [urgent, normal]);

    expect(result).toEqual([
      { key: 'normal', status: 'added', label: 'Κανονικό', fieldChanges: [] },
    ]);
  });

  it('key που έλειπε από το "to" γίνεται removed', () => {
    const result = diffPriorityMappings([urgent, normal], [urgent]);

    expect(result).toEqual([
      { key: 'normal', status: 'removed', label: 'Κανονικό', fieldChanges: [] },
    ]);
  });

  it('μετονομασία label με ίδιο key γίνεται changed, όχι remove+add', () => {
    const renamed = { ...urgent, label: 'Κρίσιμο' };
    const result = diffPriorityMappings([urgent], [renamed]);

    expect(result).toEqual([
      {
        key: 'urgent',
        status: 'changed',
        label: 'Κρίσιμο',
        fieldChanges: [{ field: 'label', from: 'Επείγον', to: 'Κρίσιμο' }],
      },
    ]);
  });

  it('ίδιο key με ίδια πεδία δεν εμφανίζεται καθόλου στο diff', () => {
    expect(diffPriorityMappings([urgent], [{ ...urgent }])).toEqual([]);
  });

  /**
   * Η αλλαγή που φράζει κάθε `createTicket` αν είναι λάθος — το ιστορικό
   * οφείλει να τη δείχνει ξεχωριστά, όχι θαμμένη σε ένα «άλλαξε η γραμμή».
   */
  it('αλλαγή zohoPriority αναφέρεται ως ξεχωριστό field change', () => {
    const result = diffPriorityMappings(
      [urgent],
      [{ ...urgent, zohoPriority: 'Urgent' }],
    );

    expect(result[0]?.fieldChanges).toEqual([
      { field: 'zohoPriority', from: 'High', to: 'Urgent' },
    ]);
  });
});

describe('diffSkippedRules (D28)', () => {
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

  it('νέο key στο "to" που δεν υπήρχε στο "from" γίνεται added', () => {
    const result = diffSkippedRules([advertising], [advertising, scheduling]);

    expect(result).toEqual([
      {
        key: 'scheduling',
        status: 'added',
        label: 'Προγραμματισμός',
        fieldChanges: [],
      },
    ]);
  });

  it('key που έλειπε από το "to" γίνεται removed', () => {
    const result = diffSkippedRules([advertising, scheduling], [advertising]);

    expect(result).toEqual([
      {
        key: 'scheduling',
        status: 'removed',
        label: 'Προγραμματισμός',
        fieldChanges: [],
      },
    ]);
  });

  it('αλλαγή disposition με ίδιο key γίνεται changed, όχι remove+add', () => {
    const relabeled = { ...advertising, disposition: 'both', labelId: 'l2' };
    const result = diffSkippedRules([advertising], [relabeled]);

    expect(result).toEqual([
      {
        key: 'advertising',
        status: 'changed',
        label: 'Διαφημιστικά',
        fieldChanges: [
          { field: 'disposition', from: 'move', to: 'both' },
          { field: 'labelId', from: '', to: 'l2' },
        ],
      },
    ]);
  });

  it('η αλλαγή markAsRead δείχνει ναι/όχι, όχι true/false', () => {
    const toggled = { ...advertising, markAsRead: false };
    const result = diffSkippedRules([advertising], [toggled]);

    expect(result[0]?.fieldChanges).toEqual([
      { field: 'markAsRead', from: 'ναι', to: 'όχι' },
    ]);
  });

  it('ίδιο key με ίδια πεδία δεν εμφανίζεται καθόλου στο diff', () => {
    const result = diffSkippedRules([advertising], [{ ...advertising }]);

    expect(result).toEqual([]);
  });
});
