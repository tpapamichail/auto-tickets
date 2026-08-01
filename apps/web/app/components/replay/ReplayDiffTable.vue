<script setup lang="ts">
import type {
  ClassificationResult,
  DecisionKind,
  ProcessedMessageStatus,
  ReplayResultView,
  ReplayResultsChangedFilter,
  ReplayRunCounters,
} from '@auto-tickets/shared';
import { computed } from 'vue';

import { formatDateTime } from '~/utils/format';

/**
 * Ο πίνακας του «τι θα άλλαζε» — ο λόγος ύπαρξης του replay lab (D34).
 *
 * ── Τρεις κανόνες ────────────────────────────────────────────────────
 * 1. **Το φίλτρο ζητιέται, δεν εφαρμόζεται εδώ.** Η σελιδοποίηση είναι
 *    server-side (D23): ένα τοπικό φιλτράρισμα θα έδειχνε «3 αλλαγές» επειδή
 *    τόσες τύχαιναν σε αυτή τη σελίδα.
 * 2. **Καμία επανάληψη του prompt.** Κάθε γραμμή δείχνει προς το
 *    `/triage/:id`, όπου ζει το πλήρες audit με το `sentPrompt` (T73).
 * 3. **Ό,τι λείπει λέγεται.** Μήνυμα που δεν υπάρχει πια στο read-model,
 *    γραμμή που απέτυχε, σελίδα που δεν φόρτωσε — τίποτα δεν γίνεται κενό
 *    κελί που διαβάζεται ως «καμία αλλαγή».
 */
const props = defineProps<{
  items: readonly ReplayResultView[];
  total: number;
  page: number;
  pageSize: number;
  changed: ReplayResultsChangedFilter;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  /** Οι μετρητές του run — η σύνοψη μετρά **όλο** το run, όχι τη σελίδα. */
  counters: ReplayRunCounters | null;
}>();

const emit = defineEmits<{
  'update:changed': [ReplayResultsChangedFilter];
  'update:page': [number];
}>();

/** Ανθρώπινο όνομα ανά πεδίο του `changedFields` (T88). */
const FIELD_LABELS: Record<string, string> = {
  isSupportRequest: 'αίτημα υποστήριξης',
  category: 'κατηγορία',
  department: 'τμήμα',
  priority: 'προτεραιότητα',
  skippedRule: 'κανόνας τακτοποίησης',
  'decision.kind': 'έκβαση',
  classification: 'ταξινόμηση',
};

/**
 * Η έκβαση που πραγματικά πήρε το μήνυμα, από το status του read-model — ίδια
 * αντιστοίχιση με τον executor (T88), ώστε η γραμμή «έκβαση» να συγκρίνει τα
 * ίδια πράγματα που σύγκρινε το πείραμα.
 */
const OLD_KIND: Partial<Record<ProcessedMessageStatus, DecisionKind>> = {
  TICKETED: 'CREATE_TICKET',
  APPENDED: 'APPEND_TO_TICKET',
  SKIPPED: 'SKIP',
  NEEDS_REVIEW: 'NEEDS_REVIEW',
};

interface DiffLine {
  field: string;
  label: string;
  before: string;
  after: string;
}

function classificationValue(
  classification: ClassificationResult | null | undefined,
  field: string,
): string {
  if (classification === null || classification === undefined) {
    return '—';
  }

  const value = (classification as unknown as Record<string, unknown>)[field];

  if (value === undefined || value === null) {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'ναι' : 'όχι';
  }

  return String(value);
}

function diffLines(row: ReplayResultView): DiffLine[] {
  return row.changedFields.map((field) => ({
    field,
    label: FIELD_LABELS[field] ?? field,
    before: beforeValue(row, field),
    after: afterValue(row, field),
  }));
}

function beforeValue(row: ReplayResultView, field: string): string {
  if (field === 'decision.kind') {
    return OLD_KIND[row.oldDecision.status] ?? String(row.oldDecision.status);
  }
  if (field === 'classification') {
    return 'καμία ταξινόμηση τότε';
  }
  return classificationValue(row.oldDecision.classification, field);
}

function afterValue(row: ReplayResultView, field: string): string {
  if (field === 'decision.kind') {
    return row.newDecision?.outcome.kind ?? '—';
  }
  if (field === 'classification') {
    return 'νέα ταξινόμηση';
  }
  return classificationValue(row.newDecision?.classification, field);
}

/** Η έκβαση του πειράματος, με τον λόγο της όταν υπάρχει. */
function outcomeLabel(row: ReplayResultView): string {
  const outcome = row.newDecision?.outcome;

  if (outcome === undefined) {
    return '—';
  }

  return outcome.reason === undefined
    ? outcome.kind
    : `${outcome.kind} (${outcome.reason})`;
}

/**
 * Τα tokens **αυτής της σελίδας**, δηλωμένα ως τέτοια: το σύνολο του run δεν
 * υπάρχει στους μετρητές, και ένα άθροισμα σελίδας βαφτισμένο «σύνολο» θα
 * ήταν ψέμα που μεγαλώνει με κάθε σελίδα.
 */
const pageTokens = computed(() =>
  props.items.reduce(
    (sum, row) => ({
      inputTokens: sum.inputTokens + (row.usage?.inputTokens ?? 0),
      outputTokens: sum.outputTokens + (row.usage?.outputTokens ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0 },
  ),
);

const summary = computed(() => {
  const counters = props.counters;

  if (counters === null) {
    return `${props.total} αποτελέσματα σε αυτό το φίλτρο.`;
  }

  return (
    `${counters.changed} από ${counters.processed} αποφάσεις που έτρεξαν ` +
    `αλλάζουν · ${counters.failed} απέτυχαν`
  );
});

const isEmpty = computed(
  () => props.status !== 'error' && props.items.length === 0,
);

const emptyMessage = computed(() =>
  props.changed === 'true'
    ? 'Καμία απόφαση δεν αλλάζει σε αυτό το πείραμα.'
    : 'Δεν υπάρχουν αποτελέσματα σε αυτό το φίλτρο.',
);

const FILTERS: { value: ReplayResultsChangedFilter; label: string; testid: string }[] =
  [
    { value: 'true', label: 'Μόνο όσα αλλάζουν', testid: 'replay-filter-changed' },
    { value: 'false', label: 'Μόνο τα αμετάβλητα', testid: 'replay-filter-unchanged' },
    { value: 'all', label: 'Όλα', testid: 'replay-filter-all' },
  ];
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p class="font-medium" data-testid="replay-diff-summary">
          {{ summary }}
        </p>
        <p class="text-sm text-muted" data-testid="replay-diff-tokens">
          tokens σε αυτή τη σελίδα: {{ pageTokens.inputTokens }} in ·
          {{ pageTokens.outputTokens }} out
        </p>
      </div>

      <div class="flex flex-wrap gap-1">
        <UButton
          v-for="filter in FILTERS"
          :key="filter.value"
          :aria-pressed="String(changed === filter.value)"
          :color="changed === filter.value ? 'primary' : 'neutral'"
          :label="filter.label"
          size="sm"
          :variant="changed === filter.value ? 'solid' : 'outline'"
          :data-testid="filter.testid"
          @click="emit('update:changed', filter.value)"
        />
      </div>
    </div>

    <UAlert
      v-if="status === 'error'"
      color="error"
      :description="error ?? ''"
      icon="i-lucide-plug-zap"
      title="Τα αποτελέσματα δεν φορτώθηκαν"
      variant="subtle"
    />

    <div v-else-if="isEmpty" class="py-6 text-center">
      <p class="font-medium">{{ emptyMessage }}</p>
      <p class="text-sm text-muted">
        Δοκίμασε άλλο φίλτρο για να δεις και τις υπόλοιπες γραμμές.
      </p>
    </div>

    <ul v-else class="divide-y divide-default">
      <li
        v-for="row in items"
        :key="row.id"
        class="space-y-2 py-3"
        data-testid="replay-diff-row"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <NuxtLink
            class="font-medium hover:underline"
            :to="`/triage/${encodeURIComponent(row.zohoMessageId)}`"
            data-testid="replay-triage-link"
          >
            {{ row.message?.subject || row.zohoMessageId }}
          </NuxtLink>

          <span class="text-sm text-muted">
            {{ formatDateTime(row.message?.receivedTime) }}
          </span>
        </div>

        <p v-if="row.message" class="text-sm text-muted">
          {{ row.message.fromAddress }}
        </p>
        <p v-else class="text-sm text-warning">
          Το μήνυμα δεν υπάρχει πια στο read-model — μένει το id του.
        </p>

        <UAlert
          v-if="row.error"
          color="warning"
          :description="`Το μήνυμα δεν ξανακρίθηκε: ${row.error}`"
          icon="i-lucide-triangle-alert"
          variant="subtle"
        />

        <template v-else>
          <p class="text-sm">
            <span class="text-muted">έκβαση τότε:</span>
            {{ OLD_KIND[row.oldDecision.status] ?? row.oldDecision.status }}
            <span class="text-muted">· τώρα:</span>
            {{ outcomeLabel(row) }}
          </p>

          <ul v-if="row.changedFields.length > 0" class="space-y-1">
            <li
              v-for="line in diffLines(row)"
              :key="line.field"
              class="text-sm"
              data-testid="replay-changed-field"
            >
              <UBadge
                color="warning"
                :label="line.label"
                size="sm"
                variant="subtle"
              />
              <span class="ml-2 line-through text-muted">{{ line.before }}</span>
              <span class="mx-1">→</span>
              <span class="font-medium">{{ line.after }}</span>
            </li>
          </ul>

          <p v-else class="text-sm text-muted">
            Καμία διαφορά — η απόφαση μένει ίδια.
          </p>
        </template>
      </li>
    </ul>

    <div
      v-if="total > pageSize"
      class="flex flex-wrap items-center justify-between gap-3"
    >
      <span class="text-sm text-muted">{{ total }} γραμμές</span>
      <UPagination
        :items-per-page="pageSize"
        :page="page"
        :total="total"
        @update:page="emit('update:page', $event)"
      />
    </div>
  </div>
</template>
