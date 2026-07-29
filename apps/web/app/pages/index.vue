<script setup lang="ts">
import { computed } from 'vue';

import ShadowReportTable from '~/components/dashboard/ShadowReportTable.vue';
import StatusCards from '~/components/dashboard/StatusCards.vue';
import {
  DASHBOARD_PERIOD_HOURS,
  type DashboardPeriodHours,
  useDashboardStore,
} from '~/stores/dashboard';

useHead({ title: 'Dashboard' });

/**
 * Dashboard λειτουργίας (T46): με μια ματιά — τι διάλεξε το σύστημα τις
 * τελευταίες ώρες, και τι θα έκανε αν δεν ήταν σε shadow mode. Η κατάσταση
 * health φαίνεται ήδη στο banner του T43 (`HealthBanner`, στο layout) — εδώ
 * μόνο μια διακριτική ένδειξη ώρας τελευταίας ενημέρωσης.
 */
const dashboard = useDashboardStore();

onMounted(() => dashboard.start());
onBeforeUnmount(() => dashboard.stop());

const periodOptions = DASHBOARD_PERIOD_HOURS.map((hours) => ({
  label: hours === 168 ? '7 μέρες' : `${hours}h`,
  value: hours,
}));

const selectedHours = computed<DashboardPeriodHours>({
  get: () => dashboard.hours,
  set: (value) => dashboard.setHours(value),
});
</script>

<template>
  <UPageHeader title="Dashboard" description="Η συνολική εικόνα του pipeline.">
    <template #links>
      <UTabs
        v-model="selectedHours"
        :items="periodOptions"
        :ui="{ list: 'w-auto' }"
      />
    </template>
  </UPageHeader>

  <UPageBody>
    <div class="mb-4 flex items-center justify-between text-xs text-muted">
      <span v-if="dashboard.lastUpdatedLabel">
        Τελευταία ενημέρωση {{ dashboard.lastUpdatedLabel }}
      </span>
      <span v-else>Δεν έχει γίνει ακόμη ενημέρωση</span>

      <UBadge
        v-if="dashboard.stale"
        color="warning"
        variant="subtle"
        data-testid="dashboard-stale-badge"
      >
        Μη ενημερωμένο — δεν φτάνει απάντηση από το api
      </UBadge>
    </div>

    <StatusCards />

    <div class="mt-8">
      <h2 class="mb-3 text-lg font-semibold">Shadow report</h2>
      <ShadowReportTable />
    </div>
  </UPageBody>
</template>
