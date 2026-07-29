<script setup lang="ts">
import { computed } from 'vue';

import { useDashboardStore } from '~/stores/dashboard';
import { buildDecisionPathCards, buildStatusCards } from '~/utils/dashboard/status-cards';

/**
 * Δύο σειρές καρτών: πρώτη ανά status (η ουρά ανθρώπου — NEEDS_REVIEW —
 * ξεχωρίζει οπτικά), δεύτερη ανά decisionPath (πόσο συχνά χρειάστηκε το
 * μοντέλο). Κάθε κάρτα εκτός του συνόλου είναι link προς `/triage` με το
 * αντίστοιχο query param (συμβόλαιο URL του T47).
 */
const dashboard = useDashboardStore();

const statusCards = computed(() => buildStatusCards(dashboard.stats));
const totalCard = computed(() =>
  statusCards.value.find((card) => card.key === 'total') ?? null,
);
const linkableStatusCards = computed(() =>
  statusCards.value.filter((card) => card.key !== 'total'),
);
const decisionPathCards = computed(() => buildDecisionPathCards(dashboard.stats));
</script>

<template>
  <div class="space-y-6">
    <p v-if="dashboard.stats === null" class="text-sm text-muted">
      Φόρτωση στατιστικών…
    </p>

    <template v-else>
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <div
          v-if="totalCard"
          data-testid="status-card-total"
          class="rounded-lg border border-default p-4"
        >
          <p class="text-sm text-muted">{{ totalCard.label }}</p>
          <p class="text-2xl font-semibold">{{ totalCard.count }}</p>
        </div>

        <ULink
          v-for="card in linkableStatusCards"
          :key="card.key"
          :to="card.to ?? undefined"
          :data-testid="`status-card-${card.key}`"
          class="block rounded-lg border p-4"
          :class="
            card.emphasis
              ? 'border-warning bg-warning/10'
              : 'border-default'
          "
        >
          <p class="text-sm text-muted">{{ card.label }}</p>
          <p class="text-2xl font-semibold">{{ card.count }}</p>
        </ULink>
      </div>

      <div>
        <p class="mb-2 text-sm text-muted">Ανά μονοπάτι απόφασης</p>
        <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <ULink
            v-for="card in decisionPathCards"
            :key="card.key"
            :to="card.to"
            :data-testid="`decision-path-card-${card.key}`"
            class="block rounded-lg border border-default p-4"
          >
            <p class="text-sm text-muted">{{ card.label }}</p>
            <p class="text-2xl font-semibold">{{ card.count }}</p>
          </ULink>
        </div>
      </div>
    </template>
  </div>
</template>
