import type {
  DepartmentMapping,
  PriorityMapping,
  SettingControl,
  SkippedRule,
} from '@auto-tickets/shared';

import { EMPTY_VALUE, formatJson } from './format';

/**
 * Το ιστορικό ρυθμίσεων (T45) δεν έχει τρεις-τέσσερις μορφές τιμών, έχει
 * αυτές τις έξι — ίδιες με τα control types του schema (T44):
 *
 * - `primitive` — string/number/boolean/select (ένα Zoho ID είναι string).
 * - `string-list` — `blockedDomains`, `dropSenders`.
 * - `department-mapping-list` — η αντιστοίχιση τμημάτων (D20).
 * - `priority-mapping-list` — η αντιστοίχιση προτεραιοτήτων (D31).
 * - `skipped-rule-list` — οι κανόνες τακτοποίησης (D28).
 * - `object` — οτιδήποτε άλλο· δεν υπάρχει σήμερα στο schema, αλλά ο τύπος
 *   μιας μελλοντικής ρύθμισης δεν πρέπει να σπάσει τη σελίδα ιστορικού.
 */
export type SettingValueShape =
  | 'primitive'
  | 'string-list'
  | 'department-mapping-list'
  | 'priority-mapping-list'
  | 'skipped-rule-list'
  | 'object';

/**
 * Ποια μορφή έχει μια τιμή ρύθμισης. Πηγή αλήθειας είναι το `control.type`
 * του schema (T44) όταν είναι γνωστό· χωρίς αυτό (π.χ. κλειδί που το
 * τρέχον schema δεν αναγνωρίζει πια) μαντεύει από το ίδιο το JS σχήμα της
 * τιμής, ώστε ένα παλιό entry του ιστορικού να μη μείνει άδειο.
 */
export function shapeOf(
  controlType: string | undefined,
  value: unknown,
): SettingValueShape {
  if (controlType === 'string-list') {
    return 'string-list';
  }
  if (controlType === 'department-mapping-list') {
    return 'department-mapping-list';
  }
  if (controlType === 'priority-mapping-list') {
    return 'priority-mapping-list';
  }
  if (controlType === 'skipped-rule-list') {
    return 'skipped-rule-list';
  }
  if (controlType !== undefined) {
    return 'primitive';
  }

  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(isSkippedRule)) {
      return 'skipped-rule-list';
    }
    if (value.length > 0 && value.every(isPriorityMapping)) {
      return 'priority-mapping-list';
    }
    return value.length > 0 && value.every(isDepartmentMapping)
      ? 'department-mapping-list'
      : 'string-list';
  }

  if (typeof value === 'object' && value !== null) {
    return 'object';
  }

  return 'primitive';
}

function isDepartmentMapping(value: unknown): value is DepartmentMapping {
  const entry = value as Partial<DepartmentMapping> | null | undefined;
  return (
    typeof entry?.key === 'string' &&
    typeof entry?.label === 'string' &&
    typeof entry?.zohoDepartmentId === 'string'
  );
}

function isPriorityMapping(value: unknown): value is PriorityMapping {
  const entry = value as Partial<PriorityMapping> | null | undefined;
  return (
    typeof entry?.key === 'string' &&
    typeof entry?.label === 'string' &&
    typeof entry?.zohoPriority === 'string'
  );
}

function isSkippedRule(value: unknown): value is SkippedRule {
  const entry = value as Partial<SkippedRule> | null | undefined;
  return (
    typeof entry?.key === 'string' &&
    typeof entry?.label === 'string' &&
    typeof entry?.disposition === 'string' &&
    typeof entry?.markAsRead === 'boolean'
  );
}

/** Μια πρωτόγονη τιμή (string/number/boolean/select), όπως διαβάζεται σε diff. */
export function formatPrimitive(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return EMPTY_VALUE;
  }
  if (typeof value === 'boolean') {
    return value ? 'ναι' : 'όχι';
  }
  return String(value);
}

/**
 * Το ελληνικό μιας τιμής `choice`, όπως το βλέπει ο χειριστής στη φόρμα
 * (`control.options[].label`) — π.χ. `move` → «Μετακίνηση σε φάκελο» (D24).
 *
 * Fallback στην ωμή τιμή, ποτέ κενό: το ιστορικό κρατά τιμές γραμμένες με
 * παλιότερο schema — μια επιλογή που καταργήθηκε πρέπει να φαίνεται ως ό,τι
 * ήταν, όχι να εξαφανίζεται. Ίδιο σκεπτικό με το «μάντεψε από το σχήμα» του
 * `shapeOf` για άγνωστα κλειδιά.
 */
export function formatChoice(value: unknown, control?: SettingControl): string {
  if (control?.type === 'choice') {
    const match = control.options.find((option) => option.value === value);
    if (match !== undefined) {
      return match.label;
    }
  }
  return formatPrimitive(value);
}

/** Μια ολόκληρη τιμή (όχι diff) — π.χ. για να δειχτεί «αρχικοποιήθηκε σε X». */
export function formatSettingValue(
  value: unknown,
  shape: SettingValueShape,
  control?: SettingControl,
): string {
  switch (shape) {
    case 'string-list':
      return Array.isArray(value) && value.length > 0
        ? value.map((item) => String(item)).join(', ')
        : EMPTY_VALUE;
    case 'department-mapping-list':
      return Array.isArray(value) && value.length > 0
        ? value
            .filter(isDepartmentMapping)
            .map((row) => row.label)
            .join(', ') || EMPTY_VALUE
        : EMPTY_VALUE;
    case 'priority-mapping-list':
      return Array.isArray(value) && value.length > 0
        ? value
            .filter(isPriorityMapping)
            .map((row) => row.label)
            .join(', ') || EMPTY_VALUE
        : EMPTY_VALUE;
    case 'skipped-rule-list':
      return Array.isArray(value) && value.length > 0
        ? value
            .filter(isSkippedRule)
            .map((row) => row.label)
            .join(', ') || EMPTY_VALUE
        : EMPTY_VALUE;
    case 'object':
      return formatJson(value);
    default:
      return formatChoice(value, control);
  }
}

export interface StringListDiff {
  added: string[];
  removed: string[];
  unchanged: string[];
}

/** Ποιες τιμές μπήκαν και ποιες βγήκαν από μία λίστα κειμένου. */
export function diffStringList(from: unknown, to: unknown): StringListDiff {
  const fromList = toStringArray(from);
  const toList = toStringArray(to);
  const fromSet = new Set(fromList);
  const toSet = new Set(toList);

  return {
    added: toList.filter((value) => !fromSet.has(value)),
    removed: fromList.filter((value) => !toSet.has(value)),
    unchanged: toList.filter((value) => fromSet.has(value)),
  };
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

export type DepartmentMappingFieldKey =
  | 'label'
  | 'description'
  | 'zohoDepartmentId';

export interface DepartmentFieldChange {
  field: DepartmentMappingFieldKey;
  from: string;
  to: string;
}

export type DepartmentDiffStatus = 'added' | 'removed' | 'changed';

export interface DepartmentDiffEntry {
  key: string;
  status: DepartmentDiffStatus;
  /** Το όνομα να δείχνεται — της νέας γραμμής, ή της παλιάς αν διαγράφηκε. */
  label: string;
  /** Άδειο εκτός από `status: 'changed'`. */
  fieldChanges: DepartmentFieldChange[];
}

const DEPARTMENT_FIELDS: DepartmentMappingFieldKey[] = [
  'label',
  'description',
  'zohoDepartmentId',
];

/**
 * Diff δύο λιστών τμημάτων **ανά `key`** (D20), όχι ανά θέση στη λίστα: το
 * `key` είναι το σταθερό αναγνωριστικό ενός τμήματος, οπότε μια μετονομασία
 * label με το ίδιο key είναι `changed`, ποτέ remove+add — αλλιώς το ιστορικό
 * θα έλεγε ψέματα ότι ένα τμήμα εξαφανίστηκε ενώ απλώς άλλαξε όνομα.
 *
 * Γραμμές που δεν άλλαξαν καθόλου **δεν** εμφανίζονται στο αποτέλεσμα.
 */
export function diffDepartmentMappings(
  from: unknown,
  to: unknown,
): DepartmentDiffEntry[] {
  const fromRows = toDepartmentMappings(from);
  const toRows = toDepartmentMappings(to);
  const fromByKey = new Map(fromRows.map((row) => [row.key, row]));
  const toByKey = new Map(toRows.map((row) => [row.key, row]));

  const entries: DepartmentDiffEntry[] = [];

  for (const row of toRows) {
    const previous = fromByKey.get(row.key);

    if (previous === undefined) {
      entries.push({
        key: row.key,
        status: 'added',
        label: row.label,
        fieldChanges: [],
      });
      continue;
    }

    const fieldChanges: DepartmentFieldChange[] = DEPARTMENT_FIELDS.filter(
      (field) => previous[field] !== row[field],
    ).map((field) => ({ field, from: previous[field], to: row[field] }));

    if (fieldChanges.length > 0) {
      entries.push({
        key: row.key,
        status: 'changed',
        label: row.label,
        fieldChanges,
      });
    }
  }

  for (const row of fromRows) {
    if (!toByKey.has(row.key)) {
      entries.push({
        key: row.key,
        status: 'removed',
        label: row.label,
        fieldChanges: [],
      });
    }
  }

  return entries;
}

function toDepartmentMappings(value: unknown): DepartmentMapping[] {
  return Array.isArray(value) ? value.filter(isDepartmentMapping) : [];
}

export type PriorityMappingFieldKey = 'label' | 'description' | 'zohoPriority';

export interface PriorityFieldChange {
  field: PriorityMappingFieldKey;
  from: string;
  to: string;
}

export type PriorityDiffStatus = 'added' | 'removed' | 'changed';

export interface PriorityDiffEntry {
  key: string;
  status: PriorityDiffStatus;
  /** Το όνομα να δείχνεται — της νέας γραμμής, ή της παλιάς αν διαγράφηκε. */
  label: string;
  /** Άδειο εκτός από `status: 'changed'`. */
  fieldChanges: PriorityFieldChange[];
}

const PRIORITY_FIELDS: PriorityMappingFieldKey[] = [
  'label',
  'description',
  'zohoPriority',
];

/**
 * Diff δύο λιστών προτεραιοτήτων **ανά `key`** (D31), ίδιο σκεπτικό με το
 * `diffDepartmentMappings` (D20): το `key` είναι το σταθερό αναγνωριστικό —
 * αυτό που βλέπει το μοντέλο — οπότε αλλαγή του `zohoPriority` με το ίδιο key
 * είναι `changed`, ποτέ remove+add.
 *
 * Γραμμές που δεν άλλαξαν καθόλου **δεν** εμφανίζονται στο αποτέλεσμα.
 */
export function diffPriorityMappings(
  from: unknown,
  to: unknown,
): PriorityDiffEntry[] {
  const fromRows = toPriorityMappings(from);
  const toRows = toPriorityMappings(to);
  const fromByKey = new Map(fromRows.map((row) => [row.key, row]));
  const toByKey = new Map(toRows.map((row) => [row.key, row]));

  const entries: PriorityDiffEntry[] = [];

  for (const row of toRows) {
    const previous = fromByKey.get(row.key);

    if (previous === undefined) {
      entries.push({
        key: row.key,
        status: 'added',
        label: row.label,
        fieldChanges: [],
      });
      continue;
    }

    const fieldChanges: PriorityFieldChange[] = PRIORITY_FIELDS.filter(
      (field) => previous[field] !== row[field],
    ).map((field) => ({ field, from: previous[field], to: row[field] }));

    if (fieldChanges.length > 0) {
      entries.push({
        key: row.key,
        status: 'changed',
        label: row.label,
        fieldChanges,
      });
    }
  }

  for (const row of fromRows) {
    if (!toByKey.has(row.key)) {
      entries.push({
        key: row.key,
        status: 'removed',
        label: row.label,
        fieldChanges: [],
      });
    }
  }

  return entries;
}

function toPriorityMappings(value: unknown): PriorityMapping[] {
  return Array.isArray(value) ? value.filter(isPriorityMapping) : [];
}

export type SkippedRuleFieldKey =
  | 'label'
  | 'description'
  | 'disposition'
  | 'folderId'
  | 'labelId'
  | 'markAsRead';

export interface SkippedRuleFieldChange {
  field: SkippedRuleFieldKey;
  from: string;
  to: string;
}

export type SkippedRuleDiffStatus = 'added' | 'removed' | 'changed';

export interface SkippedRuleDiffEntry {
  key: string;
  status: SkippedRuleDiffStatus;
  /** Το όνομα να δείχνεται — της νέας γραμμής, ή της παλιάς αν διαγράφηκε. */
  label: string;
  /** Άδειο εκτός από `status: 'changed'`. */
  fieldChanges: SkippedRuleFieldChange[];
}

const SKIPPED_RULE_FIELDS: SkippedRuleFieldKey[] = [
  'label',
  'description',
  'disposition',
  'folderId',
  'labelId',
  'markAsRead',
];

/**
 * Diff δύο λιστών κανόνων τακτοποίησης (D28) **ανά `key`**, ίδιο σκεπτικό με
 * το `diffDepartmentMappings` (D20): το `key` είναι το σταθερό αναγνωριστικό
 * ενός κανόνα, οπότε μια αλλαγή disposition με το ίδιο key είναι `changed`,
 * ποτέ remove+add.
 *
 * Γραμμές που δεν άλλαξαν καθόλου **δεν** εμφανίζονται στο αποτέλεσμα.
 */
export function diffSkippedRules(
  from: unknown,
  to: unknown,
): SkippedRuleDiffEntry[] {
  const fromRows = toSkippedRules(from);
  const toRows = toSkippedRules(to);
  const fromByKey = new Map(fromRows.map((row) => [row.key, row]));
  const toByKey = new Map(toRows.map((row) => [row.key, row]));

  const entries: SkippedRuleDiffEntry[] = [];

  for (const row of toRows) {
    const previous = fromByKey.get(row.key);

    if (previous === undefined) {
      entries.push({
        key: row.key,
        status: 'added',
        label: row.label,
        fieldChanges: [],
      });
      continue;
    }

    const fieldChanges: SkippedRuleFieldChange[] = SKIPPED_RULE_FIELDS.filter(
      (field) => String(previous[field] ?? '') !== String(row[field] ?? ''),
    ).map((field) => ({
      field,
      from: displaySkippedRuleField(previous[field]),
      to: displaySkippedRuleField(row[field]),
    }));

    if (fieldChanges.length > 0) {
      entries.push({
        key: row.key,
        status: 'changed',
        label: row.label,
        fieldChanges,
      });
    }
  }

  for (const row of fromRows) {
    if (!toByKey.has(row.key)) {
      entries.push({
        key: row.key,
        status: 'removed',
        label: row.label,
        fieldChanges: [],
      });
    }
  }

  return entries;
}

function toSkippedRules(value: unknown): SkippedRule[] {
  return Array.isArray(value) ? value.filter(isSkippedRule) : [];
}

/** Boolean γίνεται ναι/όχι, το υπόλοιπο μένει ωμό — ίδιος κανόνας με `formatPrimitive`. */
function displaySkippedRuleField(value: unknown): string {
  if (typeof value === 'boolean') {
    return value ? 'ναι' : 'όχι';
  }
  return String(value ?? '');
}
