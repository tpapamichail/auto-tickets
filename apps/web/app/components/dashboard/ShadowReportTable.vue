<script setup lang="ts">
import { computed } from 'vue';

import { useDashboardStore } from '~/stores/dashboard';
import {
  buildDecisionPathRows,
  buildDecisionRows,
  formatRangeLabel,
  isShadowModeActive,
} from '~/utils/dashboard/shadow-report';

/**
 * Ό,τι δίνει το `GET /admin/shadow-report`: αποφάσεις ανά τύπο, ανά
 * decisionPath και η κατανομή εμπιστοσύνης — όλα aggregates.
 *
 * Δεν δείχνουμε το `lowestConfidence` του report: είναι λίστα μεμονωμένων
 * μηνυμάτων (subject, confidence ανά email) και το T46 δεν φέρνει λίστες
 * μηνυμάτων εδώ (αυτό είναι το T47) — μόνο τα aggregates.
 */
const dashboard = useDashboardStore();

const shadowActive = computed(() => isShadowModeActive(dashboard.stats));
const decisionRows = computed(() =>
  dashboard.shadowReport ? buildDecisionRows(dashboard.shadowReport.totals) : [],
);
const pathRows = computed(() =>
  dashboard.shadowReport
    ? buildDecisionPathRows(dashboard.shadowReport.byDecisionPath)
    : [],
);
const confidenceRows = computed(() => dashboard.shadowReport?.confidenceDistribution ?? []);
const rangeLabel = computed(() =>
  dashboard.shadowReport ? formatRangeLabel(dashboard.shadowReport.range) : null,
);
</script>

<template>
  <div class="space-y-4">
    <p v-if="dashboard.shadowReport === null" class="text-sm text-muted">
      Φόρτωση αναφοράς shadow mode…
    </p>

    <UAlert
      v-else-if="!shadowActive"
      color="neutral"
      variant="subtle"
      icon="i-lucide-eye-off"
      title="Το σύστημα δεν είναι σε shadow mode"
      data-testid="shadow-mode-off"
    >
      <template #description>
        Δεν υπάρχουν μηνύματα σε shadow mode μέσα στην περίοδο — οι αποφάσεις
        παρακάτω είναι ήδη αυτές που εφαρμόστηκαν, όχι υποθετικές.
      </template>
    </UAlert>

    <template v-else>
      <p v-if="rangeLabel" class="text-xs text-muted">{{ rangeLabel }}</p>

      <div class="grid gap-6 sm:grid-cols-2">
        <div class="overflow-x-auto">
          <p class="mb-2 text-sm font-medium">Τι θα είχε γίνει ανά απόφαση</p>
          <table class="w-full text-sm" data-testid="shadow-decision-table">
            <thead>
              <tr class="text-left text-muted">
                <th class="py-1 pr-4">Απόφαση</th>
                <th class="py-1 pr-4 text-right">Πλήθος</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in decisionRows" :key="row.decision">
                <td class="py-1 pr-4">{{ row.label }}</td>
                <td class="py-1 pr-4 text-right">{{ row.count }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="overflow-x-auto">
          <p class="mb-2 text-sm font-medium">Ανά μονοπάτι απόφασης</p>
          <table class="w-full text-sm" data-testid="shadow-decision-path-table">
            <thead>
              <tr class="text-left text-muted">
                <th class="py-1 pr-4">Μονοπάτι</th>
                <th class="py-1 pr-4 text-right">Πλήθος</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in pathRows" :key="row.path">
                <td class="py-1 pr-4">{{ row.path }}</td>
                <td class="py-1 pr-4 text-right">{{ row.count }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="confidenceRows.length > 0" class="overflow-x-auto">
        <p class="mb-2 text-sm font-medium">Κατανομή εμπιστοσύνης</p>
        <table class="w-full text-sm" data-testid="shadow-confidence-table">
          <thead>
            <tr class="text-left text-muted">
              <th class="py-1 pr-4">Εύρος</th>
              <th class="py-1 pr-4 text-right">Πλήθος</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in confidenceRows" :key="row.bucket">
              <td class="py-1 pr-4">{{ row.bucket }}</td>
              <td class="py-1 pr-4 text-right">{{ row.count }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
