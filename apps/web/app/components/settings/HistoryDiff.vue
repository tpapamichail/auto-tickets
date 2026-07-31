<script setup lang="ts">
import type { SettingControl, SettingsChangeEntry } from '@auto-tickets/shared';
import { computed } from 'vue';

import { formatJson } from '~/utils/format';
import {
  diffDepartmentMappings,
  diffPriorityMappings,
  diffSkippedRules,
  diffStringList,
  formatSettingValue,
  shapeOf,
} from '~/utils/format-setting-value';

/**
 * Το diff μιας μεταβολής ρύθμισης (T45): πώς δείχνεται `from` → `to` ανάλογα
 * με τη μορφή της τιμής. Ποτέ ευαίσθητο ή τεράστιο περιεχόμενο εδώ —
 * τα secrets δεν περνούν ποτέ από settings (D17).
 *
 * ── Αρχικοποίηση, όχι αλλαγή (T35) ────────────────────────────────────
 * Όταν `fromSource !== 'db'` δεν υπήρχε ποτέ αποθηκευμένη τιμή στη βάση — το
 * `from` είναι απλώς η επιλυμένη τιμή του `.env`/default τη στιγμή που ο
 * χειριστής **πρωτο-έγραψε** αυτό το κλειδί. Δείχνοντάς το σαν συνηθισμένο
 * «παλιό → νέο» θα υπονοούσε μια αλλαγή ρύθμισης που ποτέ δεν συνέβη μέσα
 * από το UI. Δείχνουμε αντ' αυτού «Αρχικοποίηση», με την επιλυμένη τιμή σε
 * δεύτερο πλάνο ως πλαίσιο.
 */
const props = defineProps<{
  change: SettingsChangeEntry;
  control?: SettingControl;
}>();

const shape = computed(() => shapeOf(props.control?.type, props.change.to));
const isInitialization = computed(() => props.change.fromSource !== 'db');

const sourceLabel = computed<string | null>(() => {
  switch (props.change.fromSource) {
    case 'env':
      return '.env';
    case 'default':
      return 'προεπιλογή';
    default:
      return null;
  }
});

const stringListDiff = computed(() =>
  diffStringList(props.change.from, props.change.to),
);
const departmentDiff = computed(() =>
  diffDepartmentMappings(props.change.from, props.change.to),
);
const priorityDiff = computed(() =>
  diffPriorityMappings(props.change.from, props.change.to),
);
const skippedRuleDiff = computed(() =>
  diffSkippedRules(props.change.from, props.change.to),
);

const fromDisplay = computed(() =>
  formatSettingValue(props.change.from, shape.value, props.control),
);
const toDisplay = computed(() =>
  formatSettingValue(props.change.to, shape.value, props.control),
);

function departmentBadge(status: 'added' | 'removed' | 'changed'): {
  color: 'success' | 'error' | 'warning';
  label: string;
} {
  switch (status) {
    case 'added':
      return { color: 'success', label: 'νέο τμήμα' };
    case 'removed':
      return { color: 'error', label: 'διαγράφηκε' };
    default:
      return { color: 'warning', label: 'άλλαξαν πεδία' };
  }
}

function priorityBadge(status: 'added' | 'removed' | 'changed'): {
  color: 'success' | 'error' | 'warning';
  label: string;
} {
  switch (status) {
    case 'added':
      return { color: 'success', label: 'νέα προτεραιότητα' };
    case 'removed':
      return { color: 'error', label: 'διαγράφηκε' };
    default:
      return { color: 'warning', label: 'άλλαξαν πεδία' };
  }
}

function skippedRuleBadge(status: 'added' | 'removed' | 'changed'): {
  color: 'success' | 'error' | 'warning';
  label: string;
} {
  switch (status) {
    case 'added':
      return { color: 'success', label: 'νέος κανόνας' };
    case 'removed':
      return { color: 'error', label: 'διαγράφηκε' };
    default:
      return { color: 'warning', label: 'άλλαξαν πεδία' };
  }
}
</script>

<template>
  <div class="text-sm" data-testid="history-diff">
    <UBadge
      v-if="isInitialization"
      class="mb-1"
      color="neutral"
      label="Αρχικοποίηση"
      size="sm"
      variant="subtle"
      data-testid="initialization-badge"
    />

    <template v-if="shape === 'string-list'">
      <div class="space-y-1">
        <p
          v-if="stringListDiff.added.length === 0 && stringListDiff.removed.length === 0"
          class="text-muted"
          data-testid="list-diff-empty"
        >
          Καμία αλλαγή στη λίστα.
        </p>
        <p v-if="stringListDiff.added.length > 0">
          <span class="text-xs text-muted">προστέθηκαν:</span>
          <span
            v-for="value in stringListDiff.added"
            :key="`added-${value}`"
            class="ms-1 rounded bg-success/10 px-1.5 py-0.5 text-success"
          >{{ value }}</span>
        </p>
        <p v-if="stringListDiff.removed.length > 0">
          <span class="text-xs text-muted">αφαιρέθηκαν:</span>
          <span
            v-for="value in stringListDiff.removed"
            :key="`removed-${value}`"
            class="ms-1 rounded bg-error/10 px-1.5 py-0.5 text-error line-through"
          >{{ value }}</span>
        </p>
      </div>
    </template>

    <template v-else-if="shape === 'department-mapping-list'">
      <ul class="space-y-1">
        <li
          v-for="entry in departmentDiff"
          :key="entry.key"
          class="flex flex-wrap items-center gap-x-2 gap-y-0.5"
          data-testid="department-diff-row"
        >
          <UBadge
            :color="departmentBadge(entry.status).color"
            :label="departmentBadge(entry.status).label"
            size="sm"
            variant="subtle"
          />
          <span class="font-medium">{{ entry.label }}</span>
          <span class="text-xs text-muted">({{ entry.key }})</span>
          <ul
            v-if="entry.fieldChanges.length > 0"
            class="w-full ms-1 list-disc ps-5 text-xs text-muted"
          >
            <li v-for="fieldChange in entry.fieldChanges" :key="fieldChange.field">
              {{ fieldChange.field }}: {{ fieldChange.from }} → {{ fieldChange.to }}
            </li>
          </ul>
        </li>
      </ul>
      <p
        v-if="departmentDiff.length === 0"
        class="text-muted"
        data-testid="department-diff-empty"
      >
        Καμία αλλαγή στα τμήματα.
      </p>
    </template>

    <template v-else-if="shape === 'priority-mapping-list'">
      <ul class="space-y-1">
        <li
          v-for="entry in priorityDiff"
          :key="entry.key"
          class="flex flex-wrap items-center gap-x-2 gap-y-0.5"
          data-testid="priority-diff-row"
        >
          <UBadge
            :color="priorityBadge(entry.status).color"
            :label="priorityBadge(entry.status).label"
            size="sm"
            variant="subtle"
          />
          <span class="font-medium">{{ entry.label }}</span>
          <span class="text-xs text-muted">({{ entry.key }})</span>
          <ul
            v-if="entry.fieldChanges.length > 0"
            class="w-full ms-1 list-disc ps-5 text-xs text-muted"
          >
            <li v-for="fieldChange in entry.fieldChanges" :key="fieldChange.field">
              {{ fieldChange.field }}: {{ fieldChange.from }} → {{ fieldChange.to }}
            </li>
          </ul>
        </li>
      </ul>
      <p
        v-if="priorityDiff.length === 0"
        class="text-muted"
        data-testid="priority-diff-empty"
      >
        Καμία αλλαγή στις προτεραιότητες.
      </p>
    </template>

    <template v-else-if="shape === 'skipped-rule-list'">
      <ul class="space-y-1">
        <li
          v-for="entry in skippedRuleDiff"
          :key="entry.key"
          class="flex flex-wrap items-center gap-x-2 gap-y-0.5"
          data-testid="skipped-rule-diff-row"
        >
          <UBadge
            :color="skippedRuleBadge(entry.status).color"
            :label="skippedRuleBadge(entry.status).label"
            size="sm"
            variant="subtle"
          />
          <span class="font-medium">{{ entry.label }}</span>
          <span class="text-xs text-muted">({{ entry.key }})</span>
          <ul
            v-if="entry.fieldChanges.length > 0"
            class="w-full ms-1 list-disc ps-5 text-xs text-muted"
          >
            <li v-for="fieldChange in entry.fieldChanges" :key="fieldChange.field">
              {{ fieldChange.field }}: {{ fieldChange.from }} → {{ fieldChange.to }}
            </li>
          </ul>
        </li>
      </ul>
      <p
        v-if="skippedRuleDiff.length === 0"
        class="text-muted"
        data-testid="skipped-rule-diff-empty"
      >
        Καμία αλλαγή στους κανόνες τακτοποίησης.
      </p>
    </template>

    <template v-else-if="shape === 'object'">
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <p class="text-xs text-muted">
            {{ isInitialization ? 'πριν' : 'παλιό' }}
          </p>
          <pre class="overflow-x-auto rounded bg-elevated p-2 text-xs">{{ formatJson(change.from) }}</pre>
        </div>
        <div>
          <p class="text-xs text-muted">νέο</p>
          <pre class="overflow-x-auto rounded bg-elevated p-2 text-xs">{{ formatJson(change.to) }}</pre>
        </div>
      </div>
    </template>

    <template v-else>
      <span v-if="!isInitialization" data-testid="primitive-diff">
        {{ fromDisplay }} → {{ toDisplay }}
      </span>
      <span v-else data-testid="primitive-diff">
        {{ toDisplay }}
        <span class="text-xs text-muted">
          (πριν: {{ fromDisplay }}<template v-if="sourceLabel"> από {{ sourceLabel }}</template>)
        </span>
      </span>
    </template>
  </div>
</template>
