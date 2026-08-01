<script setup lang="ts">
import type {
  DecisionPath,
  ProcessedMessageStatus,
  ReplayPreviewResponse,
} from '@auto-tickets/shared';
import { DECISION_PATHS, PROCESSED_MESSAGE_STATUSES } from '@auto-tickets/shared';
import { computed } from 'vue';

import type { DiscoveryEntry } from '~/stores/discovery';
import type { ReplayFormFilters, ReplayOverrideField } from '~/stores/replay';
import { decisionPathLabel, statusMeta } from '~/utils/triage-display';

/**
 * Η φόρμα του πειράματος (D34, T90).
 *
 * ── Τρεις κανόνες ────────────────────────────────────────────────────
 * 1. **Το κουμπί εκτέλεσης ανοίγει μόνο μετά από προεπισκόπηση με επιλέξιμα
 *    μηνύματα.** Κάθε run κοστίζει πραγματικά tokens σε πραγματικό πάροχο· το
 *    D34 θέλει το κόστος ορατό *πριν* την εκκίνηση, όχι δίπλα της.
 * 2. **Το κενό σημαίνει «όπως τώρα».** Κάθε override δείχνει την τρέχουσα τιμή
 *    της παραγωγής και το λέει ρητά — αλλιώς ένα κενό πεδίο διαβάζεται ως
 *    μηδέν, και μια θερμοκρασία 0 από παραδρομή είναι άλλο πείραμα.
 * 3. **Καμία ρύθμιση με το όνομά της.** Ετικέτες, βοήθεια και όρια έρχονται
 *    από το settings schema (`fields`), όπως στη φόρμα ρυθμίσεων.
 */
const props = defineProps<{
  filters: ReplayFormFilters;
  /** Μόνο ό,τι όρισε ρητά ο χειριστής — κλειδιά του candidate config. */
  overrides: Record<string, unknown>;
  fields: ReplayOverrideField[];
  models: DiscoveryEntry;
  preview: ReplayPreviewResponse | null;
  previewStatus: 'idle' | 'loading' | 'ready' | 'error';
  previewError: string | null;
  createStatus: 'idle' | 'creating' | 'error';
  createError: string | null;
  /** Το run που ήδη τρέχει (`409`) — γίνεται σύνδεσμος, όχι σκέτο μήνυμα. */
  activeRunId: string | null;
  /** Κλειδιά του πειράματος που το schema δεν περιέγραψε — ορατά, ποτέ σιωπηλά. */
  unmatchedKeys?: string[];
}>();

const emit = defineEmits<{
  'update:filter': [Partial<ReplayFormFilters>];
  'update:override': [string, unknown];
  preview: [];
  submit: [];
  'refresh-models': [];
}>();

/** Το reka-ui απαγορεύει κενή τιμή σε `SelectItem` — «όλα» θέλει δικό του σύμβολο. */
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

const modelItems = computed(() =>
  props.models.options.map((option) => ({
    label: option.hint ? `${option.label} — ${option.hint}` : option.label,
    value: option.value,
    disabled: option.disabled,
  })),
);

/** Με λίστα διαλέγεις· χωρίς λίστα γράφεις — η αποτυχία δεν κλειδώνει (D19). */
const canSelectModel = computed(
  () => props.models.status !== 'error' && modelItems.value.length > 0,
);

const canRun = computed(
  () =>
    props.preview !== null &&
    props.preview.eligible > 0 &&
    props.createStatus !== 'creating',
);

/** Γιατί δεν ξεκινά — ποτέ κλειστό κουμπί χωρίς εξήγηση δίπλα του. */
const blockedReason = computed<string | null>(() => {
  if (props.createStatus === 'creating') {
    return 'Το πείραμα ξεκινά…';
  }
  if (props.preview === null) {
    return (
      'Κάνε πρώτα προεπισκόπηση: το κόστος του πειράματος φαίνεται πριν ' +
      'ξεκινήσει, όχι μετά.'
    );
  }
  if (props.preview.eligible === 0) {
    return (
      'Κανένα επιλέξιμο μήνυμα — τα φίλτρα δεν έπιασαν τίποτα με ' +
      'αποθηκευμένο prompt. Χαλάρωσε το εύρος ή τα φίλτρα.'
    );
  }
  return null;
});

function overrideOf(key: string): unknown {
  return props.overrides[key];
}

function numberOverride(key: string): number | undefined {
  const value = overrideOf(key);
  return typeof value === 'number' ? value : undefined;
}

function stringOverride(key: string): string {
  const value = overrideOf(key);
  return typeof value === 'string' ? value : '';
}

/** Δεκαδικά με κόμμα — ίδια γραφή με το υπόλοιπο UI. */
function formatCurrent(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return 'χωρίς τιμή';
  }
  if (typeof value === 'number') {
    return String(value).replace('.', ',');
  }
  return String(value);
}

function boundsOf(field: ReplayOverrideField): Record<string, number> {
  return field.control.type === 'number'
    ? {
        ...(field.control.min !== undefined ? { min: field.control.min } : {}),
        ...(field.control.max !== undefined ? { max: field.control.max } : {}),
        ...(field.control.step !== undefined ? { step: field.control.step } : {}),
      }
    : {};
}

function onFilterDate(field: 'from' | 'to', value: string): void {
  emit('update:filter', { [field]: value === '' ? null : value });
}

function onLimit(value: number | undefined): void {
  emit('update:filter', {
    limit: typeof value === 'number' && Number.isFinite(value) ? value : null,
  });
}
</script>

<template>
  <UCard>
    <template #header>
      <div>
        <h2 class="text-lg font-semibold">Νέο πείραμα</h2>
        <p class="text-sm text-muted">
          Ξανατρέχει την ταξινόμηση πάνω σε ιστορικά μηνύματα και δείχνει ποιες
          αποφάσεις θα άλλαζαν. Καμία εγγραφή στο Zoho, καμία αλλαγή στην
          παραγωγή.
        </p>
      </div>
    </template>

    <div class="space-y-6">
      <!-- ── Ποια μηνύματα ─────────────────────────────────────── -->
      <section class="space-y-2">
        <h3 class="text-sm font-semibold">Ποια μηνύματα</h3>

        <div class="flex flex-wrap items-end gap-3">
          <UFormField label="Από">
            <UInput
              :model-value="filters.from ?? ''"
              type="date"
              @update:model-value="onFilterDate('from', String($event))"
            />
          </UFormField>

          <UFormField label="Έως">
            <UInput
              :model-value="filters.to ?? ''"
              type="date"
              @update:model-value="onFilterDate('to', String($event))"
            />
          </UFormField>

          <UFormField label="Status">
            <USelect
              class="w-48"
              :items="statusItems"
              :model-value="filters.status ?? ALL"
              @update:model-value="
                emit('update:filter', {
                  status:
                    String($event) === ALL
                      ? null
                      : (String($event) as ProcessedMessageStatus),
                })
              "
            />
          </UFormField>

          <UFormField label="Ποιος έκρινε">
            <USelect
              class="w-56"
              :items="decisionPathItems"
              :model-value="filters.decisionPath ?? ALL"
              @update:model-value="
                emit('update:filter', {
                  decisionPath:
                    String($event) === ALL
                      ? null
                      : (String($event) as DecisionPath),
                })
              "
            />
          </UFormField>

          <UFormField
            help="Κενό σημαίνει το όριο ασφαλείας του συστήματος."
            label="Όριο μηνυμάτων"
          >
            <UInputNumber
              class="w-40"
              :min="1"
              :model-value="filters.limit ?? undefined"
              @update:model-value="onLimit($event)"
            />
          </UFormField>
        </div>
      </section>

      <!-- ── Με τι να τρέξει ───────────────────────────────────── -->
      <section class="space-y-3">
        <h3 class="text-sm font-semibold">Με τι να τρέξει</h3>

        <p class="text-sm text-muted" data-testid="replay-lists-note">
          Τα τμήματα, οι κανόνες τακτοποίησης και οι προτεραιότητες δεν
          αλλάζουν από εδώ (v1): αν το πείραμα θέλει άλλη λίστα, άλλαξέ την
          προσωρινά στις ρυθμίσεις και ξανατρέξε το.
        </p>

        <p v-if="unmatchedKeys?.length" class="text-sm text-warning">
          Δεν βρέθηκε περιγραφή στο schema για:
          {{ unmatchedKeys.join(', ') }} — τα πεδία λείπουν από τη φόρμα.
        </p>

        <div
          v-for="field in fields"
          :key="field.key"
          class="space-y-1 border-t border-default pt-3 first:border-t-0"
        >
          <span class="text-sm font-medium">{{ field.label }}</span>
          <p v-if="field.help" class="text-sm text-muted">{{ field.help }}</p>

          <!--
            Ο κανόνας του D34/D19 σε μία γραμμή ανά πεδίο: κενό = «όπως τώρα».
          -->
          <p class="text-xs text-muted" data-testid="replay-override-hint">
            κληρονομείται από τις ρυθμίσεις:
            {{ formatCurrent(field.current) }}
          </p>

          <div class="flex max-w-xl items-center gap-1">
            <template v-if="field.control.type === 'model-select'">
              <USelectMenu
                v-if="canSelectModel"
                class="flex-1"
                :items="modelItems"
                :model-value="stringOverride(field.key)"
                value-key="value"
                data-testid="replay-model-select"
                @update:model-value="emit('update:override', field.key, $event)"
              />
              <UInput
                v-else
                class="flex-1"
                :model-value="stringOverride(field.key)"
                placeholder="όπως τώρα"
                data-testid="replay-model-free"
                @update:model-value="emit('update:override', field.key, $event)"
              />
              <UButton
                color="neutral"
                icon="i-lucide-refresh-cw"
                :loading="models.status === 'loading'"
                title="Φέρε τη λίστα μοντέλων"
                variant="ghost"
                data-testid="replay-models-refresh"
                @click="emit('refresh-models')"
              />
            </template>

            <UInputNumber
              v-else-if="field.control.type === 'number'"
              v-bind="boundsOf(field)"
              class="w-56"
              :model-value="numberOverride(field.key)"
              @update:model-value="emit('update:override', field.key, $event)"
            />

            <UInput
              v-else
              class="flex-1"
              :model-value="stringOverride(field.key)"
              placeholder="όπως τώρα"
              @update:model-value="emit('update:override', field.key, $event)"
            />

            <UButton
              v-if="overrideOf(field.key) !== undefined"
              color="neutral"
              icon="i-lucide-undo-2"
              title="Πίσω στην τρέχουσα τιμή"
              variant="ghost"
              @click="emit('update:override', field.key, null)"
            />
          </div>
        </div>

        <p v-if="models.status === 'error'" class="text-sm text-warning">
          {{ models.error }} Το μοντέλο γράφεται με το χέρι — ο έλεγχος θα γίνει
          στην εκκίνηση.
        </p>
      </section>

      <!-- ── Το κόστος, πριν ────────────────────────────────────── -->
      <section class="space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            color="neutral"
            icon="i-lucide-calculator"
            label="Προεπισκόπηση"
            :loading="previewStatus === 'loading'"
            variant="outline"
            data-testid="replay-preview-button"
            @click="emit('preview')"
          />

          <UButton
            color="primary"
            :disabled="!canRun"
            icon="i-lucide-play"
            label="Εκτέλεση πειράματος"
            :loading="createStatus === 'creating'"
            data-testid="replay-submit"
            @click="emit('submit')"
          />
        </div>

        <div
          v-if="preview"
          class="rounded-lg border border-default p-3 text-sm"
          data-testid="replay-preview"
        >
          <p>
            {{ preview.matched }} μηνύματα ταιριάζουν ·
            <span class="font-medium">{{ preview.eligible }} επιλέξιμα</span> ·
            {{ preview.ineligible }} χωρίς αποθηκευμένο prompt
          </p>
          <p class="text-muted">
            εκτίμηση κόστους: {{ preview.tokenEstimate.inputTokens }} tokens
            εισόδου · {{ preview.tokenEstimate.outputTokens }} tokens εξόδου
          </p>
        </div>

        <p
          v-if="blockedReason"
          class="text-sm text-muted"
          data-testid="replay-blocked"
        >
          {{ blockedReason }}
        </p>

        <p v-if="previewError" class="text-sm text-error">
          Η προεπισκόπηση δεν έγινε: {{ previewError }}
        </p>

        <div
          v-if="createError"
          class="rounded-lg border border-error/40 p-3 text-sm text-error"
          role="alert"
        >
          <p>{{ createError }}</p>
          <NuxtLink
            v-if="activeRunId"
            class="underline"
            :to="`/replay/${activeRunId}`"
            data-testid="replay-active-run-link"
          >
            Δες το πείραμα που τρέχει
          </NuxtLink>
        </div>
      </section>
    </div>
  </UCard>
</template>
