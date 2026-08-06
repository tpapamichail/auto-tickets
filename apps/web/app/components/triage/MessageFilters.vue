<script setup lang="ts">
import type {
  DecisionPath,
  DecisionReason,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';
import {
  DECISION_PATHS,
  NEEDS_REVIEW_REASONS,
  PROCESSED_MESSAGE_STATUSES,
  SKIP_REASONS,
} from '@auto-tickets/shared';
import { computed } from 'vue';

import {
  decisionPathLabel,
  decisionReasonLabel,
  statusMeta,
} from '~/utils/triage-display';
import { hasActiveFilters, type TriageFilters } from '~/utils/triage-query';

/**
 * Τα φίλτρα της λίστας. Το component **δεν κρατά κατάσταση**: ό,τι δείχνει
 * έρχεται από το store (άρα από το URL) και κάθε αλλαγή γυρίζει εκεί. Έτσι το
 * refresh, το back και ένας σύνδεσμος από το dashboard δίνουν ακριβώς την ίδια
 * εικόνα, χωρίς δεύτερη πηγή αλήθειας.
 */
const props = defineProps<{ filters: TriageFilters; search: string }>();

const emit = defineEmits<{
  'update:filters': [Partial<TriageFilters>];
  'update:search': [string];
  reset: [];
}>();

/**
 * Το reka-ui απαγορεύει κενή τιμή σε `SelectItem`, οπότε το «όλα» χρειάζεται
 * δικό του σύμβολο — δεν είναι τιμή του API και δεν φτάνει ποτέ σε query.
 */
const ALL = '__all__';

const statusItems = computed(() => [
  { label: 'Όλα τα status', value: ALL },
  ...PROCESSED_MESSAGE_STATUSES.map((status) => ({
    label: statusMeta(status).label,
    value: status,
  })),
]);

const decisionPathItems = computed(() => [
  { label: 'Όλα τα μονοπάτια', value: ALL },
  ...DECISION_PATHS.map((path) => ({
    label: decisionPathLabel(path),
    value: path,
  })),
]);

/**
 * D37 — και τα δύο enum μαζί, με τη σειρά που τα γράφει το `shared`: πρώτα οι
 * λόγοι απόρριψης, μετά οι λόγοι ανθρώπινης κρίσης.
 */
const reasonItems = computed(() => [
  { label: 'Όλοι οι λόγοι', value: ALL },
  ...[...SKIP_REASONS, ...NEEDS_REVIEW_REASONS].map((reason) => ({
    label: decisionReasonLabel(reason),
    value: reason as string,
  })),
]);

const isFiltered = computed(() => hasActiveFilters(props.filters));

function onStatus(value: string): void {
  emit('update:filters', {
    status: value === ALL ? null : (value as ProcessedMessageStatus),
  });
}

function onDecisionPath(value: string): void {
  emit('update:filters', {
    decisionPath: value === ALL ? null : (value as DecisionPath),
  });
}

function onReason(value: string): void {
  emit('update:filters', {
    reason: value === ALL ? null : (value as DecisionReason),
  });
}

function onDate(field: 'from' | 'to', value: string): void {
  emit('update:filters', { [field]: value === '' ? null : value });
}
</script>

<template>
  <div class="flex flex-wrap items-end gap-3">
    <UFormField label="Αναζήτηση" class="min-w-56 flex-1">
      <UInput
        :model-value="search"
        icon="i-lucide-search"
        placeholder="θέμα ή αποστολέας"
        class="w-full"
        @update:model-value="emit('update:search', String($event))"
      />
    </UFormField>

    <UFormField label="Status">
      <USelect
        :items="statusItems"
        :model-value="filters.status ?? ALL"
        class="w-48"
        @update:model-value="onStatus(String($event))"
      />
    </UFormField>

    <UFormField label="Ποιος έκρινε">
      <USelect
        :items="decisionPathItems"
        :model-value="filters.decisionPath ?? ALL"
        class="w-56"
        @update:model-value="onDecisionPath(String($event))"
      />
    </UFormField>

    <UFormField label="Λόγος">
      <USelect
        :items="reasonItems"
        :model-value="filters.reason ?? ALL"
        class="w-56"
        @update:model-value="onReason(String($event))"
      />
    </UFormField>

    <UFormField label="Από">
      <UInput
        :model-value="filters.from ?? ''"
        type="date"
        @update:model-value="onDate('from', String($event))"
      />
    </UFormField>

    <UFormField label="Έως">
      <UInput
        :model-value="filters.to ?? ''"
        type="date"
        @update:model-value="onDate('to', String($event))"
      />
    </UFormField>

    <UButton
      v-if="isFiltered"
      color="neutral"
      icon="i-lucide-filter-x"
      label="Καθάρισμα"
      variant="ghost"
      @click="emit('reset')"
    />
  </div>
</template>
