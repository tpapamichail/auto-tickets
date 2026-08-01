<script setup lang="ts">
import type { ReplayRun, ReplayRunStatus } from '@auto-tickets/shared';
import { computed } from 'vue';

import { formatDateTime } from '~/utils/format';
import { decisionPathLabel, statusMeta } from '~/utils/triage-display';

/**
 * Ένα πείραμα σε μία κάρτα — **η ίδια** στη λίστα και στη λεπτομέρεια: οι δύο
 * σελίδες απαντούν στην ίδια ερώτηση («τι έτρεξε και πού βρίσκεται»), και δύο
 * αντίγραφα θα απέκλιναν στην πρώτη αλλαγή.
 *
 * Δύο πράγματα δεν κρύβονται ποτέ (D34): τα **μη αναπαράξιμα** μηνύματα —μία
 * φράση, ακόμη κι όταν είναι μηδέν— και το **σφάλμα** ενός `FAILED` run,
 * ολόκληρο.
 */
const props = defineProps<{
  run: ReplayRun;
  /**
   * `κλειδί candidate config → ετικέτα`, από το settings schema. Χωρίς αυτές
   * η κάρτα δείχνει το ωμό κλειδί του wire: καλύτερο από ελληνικό όνομα
   * μαντεμένο εδώ, που θα απέκλινε από τη φόρμα ρυθμίσεων.
   */
  configLabels?: Record<string, string>;
  /** Σύνδεσμος προς τη λεπτομέρεια — λείπει όταν είμαστε ήδη εκεί. */
  to?: string | null;
}>();

interface RunStatusMeta {
  label: string;
  color: 'neutral' | 'info' | 'success' | 'error';
  icon: string;
}

const RUN_STATUS: Record<ReplayRunStatus, RunStatusMeta> = {
  PENDING: { label: 'Σε αναμονή', color: 'neutral', icon: 'i-lucide-clock' },
  RUNNING: { label: 'Τρέχει', color: 'info', icon: 'i-lucide-loader' },
  DONE: {
    label: 'Ολοκληρώθηκε',
    color: 'success',
    icon: 'i-lucide-circle-check',
  },
  FAILED: { label: 'Απέτυχε', color: 'error', icon: 'i-lucide-octagon-x' },
};

const meta = computed<RunStatusMeta>(
  () =>
    // Άγνωστο status σημαίνει ότι το api προχώρησε και το UI έμεινε πίσω: το
    // δείχνουμε ωμό αντί να το κρύψουμε.
    RUN_STATUS[props.run.status] ?? {
      label: String(props.run.status),
      color: 'neutral',
      icon: 'i-lucide-circle-help',
    },
);

const counters = computed(() => props.run.counters);

/**
 * Η φράση των μη αναπαράξιμων. Υπάρχει **πάντα**: το «κανένα» είναι κι αυτό
 * απάντηση, και μια φράση που εμφανίζεται μόνο στα άσχημα νέα διαβάζεται ως
 * έκπληξη αντί για μετρημένο δεδομένο.
 */
const ineligibleSentence = computed(() => {
  const { ineligible, matched } = counters.value;

  return ineligible === 0
    ? `Κανένα μήνυμα δεν έμεινε εκτός: και τα ${matched} είχαν αποθηκευμένο prompt.`
    : `${ineligible} από τα ${matched} μηνύματα δεν είχαν αποθηκευμένο prompt — ` +
        'δεν ήταν αναπαράξιμα και δεν έτρεξαν.';
});

/** Τα φίλτρα corpus σε μία σειρά — τι κοίταξε το πείραμα. */
const filterParts = computed<string[]>(() => {
  const filters = props.run.filters;
  const parts: string[] = [];

  if (filters.from !== undefined) {
    parts.push(`από ${formatDateTime(filters.from)}`);
  }
  if (filters.to !== undefined) {
    parts.push(`έως ${formatDateTime(filters.to)}`);
  }
  if (filters.status !== undefined) {
    parts.push(statusMeta(filters.status).label);
  }
  if (filters.decisionPath !== undefined) {
    parts.push(decisionPathLabel(filters.decisionPath));
  }
  parts.push(`έως ${filters.limit} μηνύματα`);

  return parts;
});

/**
 * Το candidate config όπως διαβάζεται: μόνο οι **βαθμωτές** τιμές. Οι τρεις
 * λίστες είναι δεδομένα δεκάδων γραμμών — σε κάρτα σύνοψης θα ήταν τοίχος, και
 * η v1 δεν τις αλλάζει ούτως ή άλλως από το πείραμα.
 */
const configEntries = computed(() =>
  Object.entries(props.run.candidateConfig)
    .filter(([, value]) => typeof value !== 'object')
    .map(([key, value]) => ({
      key,
      label: props.configLabels?.[key] ?? key,
      value: formatValue(value),
    })),
);

/** Δεκαδικά με κόμμα, όπως παντού στο UI — χωρίς `Intl` (utils/format). */
function formatValue(value: unknown): string {
  if (typeof value === 'number') {
    return String(value).replace('.', ',');
  }
  if (typeof value === 'boolean') {
    return value ? 'ναι' : 'όχι';
  }
  return String(value);
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <UBadge
            :color="meta.color"
            :icon="meta.icon"
            :label="meta.label"
            variant="subtle"
          />
          <NuxtLink v-if="to" :to="to" class="font-medium hover:underline">
            Πείραμα {{ run.id }}
          </NuxtLink>
          <span v-else class="font-medium">Πείραμα {{ run.id }}</span>
        </div>

        <span class="text-sm text-muted">
          {{ formatDateTime(run.createdAt) }}
        </span>
      </div>
    </template>

    <div class="space-y-4">
      <div class="space-y-1" data-testid="replay-progress">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <span class="text-sm">
            {{ counters.processed }} από {{ counters.eligible }} επιλέξιμα
            μηνύματα έτρεξαν
          </span>
          <span class="text-sm text-muted">
            {{ counters.changed }} αποφάσεις αλλάζουν ·
            {{ counters.failed }} απέτυχαν
          </span>
        </div>

        <UProgress
          :max="Math.max(counters.eligible, 1)"
          :model-value="counters.processed"
          size="sm"
        />
      </div>

      <p class="text-sm text-muted" data-testid="replay-ineligible">
        {{ ineligibleSentence }}
      </p>

      <UAlert
        v-if="run.error"
        color="error"
        :description="run.error"
        icon="i-lucide-octagon-alert"
        title="Το πείραμα σταμάτησε"
        variant="subtle"
        data-testid="replay-run-error"
      />

      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <p class="text-xs text-muted">Τι κοίταξε</p>
          <p class="text-sm">{{ filterParts.join(' · ') }}</p>
        </div>

        <div>
          <p class="text-xs text-muted">Με τι έτρεξε</p>
          <dl class="text-sm">
            <div
              v-for="entry in configEntries"
              :key="entry.key"
              class="flex flex-wrap justify-between gap-2"
            >
              <dt class="text-muted">{{ entry.label }}</dt>
              <dd class="font-medium">{{ entry.value }}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>

    <template #footer>
      <!--
        Οι εκδόσεις της **παραγωγής** τη στιγμή του run (D34): χωρίς αυτές, μια
        ανάγνωση μηνών μετά δεν ξέρει τι σύγκρινε το πείραμα.
      -->
      <p class="text-xs text-muted">
        prompt {{ run.promptVersion }} · ρυθμίσεις v{{ run.settingsVersion }} ·
        τελευταία ενημέρωση {{ formatDateTime(run.updatedAt) }}
      </p>
    </template>
  </UCard>
</template>
