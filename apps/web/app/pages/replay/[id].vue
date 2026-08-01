<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import ReplayDiffTable from '~/components/replay/ReplayDiffTable.vue';
import ReplayRunCard from '~/components/replay/ReplayRunCard.vue';
import { useReplayStore } from '~/stores/replay';

/**
 * Ένα πείραμα: οι μετρητές του ζωντανά, και ο πίνακας του τι θα άλλαζε.
 *
 * **Τα αποτελέσματα δεν κάνουν polling** (D34/T90): όσο το run τρέχει ρωτάμε
 * μόνο τους μετρητές του. Ο πίνακας φορτώνεται μία φορά, όταν το run
 * τελειώσει ή όταν τον ζητήσει ρητά ο χειριστής — μια λίστα 500 γραμμών κάθε
 * τρία δευτερόλεπτα είναι κόστος χωρίς πληροφορία.
 */
useHead({ title: 'Replay — πείραμα' });

const route = useRoute();
const store = useReplayStore();

const runId = computed(() => String(route.params.id ?? ''));

/** Ζήτησε κανείς τα αποτελέσματα αυτού του run; */
const resultsRequested = ref(false);

watch(
  runId,
  (id) => {
    resultsRequested.value = false;
    store.startRunPolling(id);
    // Οι ετικέτες του candidate config έρχονται από το settings schema — αν
    // αποτύχουν, η κάρτα δείχνει τα ωμά κλειδιά και τίποτα δεν σπάει.
    void store.loadForm();
  },
  { immediate: true },
);

const isFinished = computed(
  () => store.run?.status === 'DONE' || store.run?.status === 'FAILED',
);

/** Μόλις τελειώσει το run, ο πίνακας φορτώνεται **μία** φορά μόνος του. */
watch(isFinished, (finished) => {
  if (finished && !resultsRequested.value) {
    void showResults();
  }
});

async function showResults(): Promise<void> {
  resultsRequested.value = true;
  await store.loadResults(runId.value);
}

onBeforeUnmount(() => store.stopRunPolling());
</script>

<template>
  <div class="space-y-6">
    <UButton
      color="neutral"
      icon="i-lucide-arrow-left"
      label="Πίσω στα πειράματα"
      to="/replay"
      variant="ghost"
    />

    <div v-if="store.runStatus === 'loading'" class="space-y-3">
      <USkeleton class="h-8 w-2/3" />
      <USkeleton class="h-40 w-full" />
    </div>

    <UAlert
      v-else-if="store.runStatus === 'not-found'"
      color="warning"
      :description="`Κανένα πείραμα με id «${runId}».`"
      icon="i-lucide-file-question"
      title="Δεν βρέθηκε αυτό το πείραμα"
      variant="subtle"
    />

    <UAlert
      v-else-if="store.runStatus === 'error'"
      color="error"
      :description="store.runError ?? ''"
      icon="i-lucide-plug-zap"
      title="Το πείραμα δεν φορτώθηκε"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="store.loadRun(runId)"
        />
      </template>
    </UAlert>

    <template v-else-if="store.run">
      <ReplayRunCard :config-labels="store.overrideLabels" :run="store.run" />

      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-lg font-semibold">Τι θα άλλαζε</h2>

          <UButton
            v-if="!resultsRequested"
            color="neutral"
            icon="i-lucide-table"
            :label="
              isFinished
                ? 'Φόρτωσε τα αποτελέσματα'
                : 'Δες όσα έχουν βγει μέχρι τώρα'
            "
            variant="outline"
            @click="showResults()"
          />
          <UButton
            v-else
            color="neutral"
            icon="i-lucide-refresh-cw"
            label="Ανανέωση"
            :loading="store.resultsStatus === 'loading'"
            variant="ghost"
            @click="store.loadResults(runId)"
          />
        </div>

        <p v-if="!resultsRequested" class="text-sm text-muted">
          Ο πίνακας φορτώνεται όταν τον ζητήσεις — όσο το πείραμα τρέχει,
          ενημερώνονται μόνο οι μετρητές παραπάνω.
        </p>

        <ReplayDiffTable
          v-else
          :changed="store.resultsChanged"
          :counters="store.run.counters"
          :error="store.resultsError"
          :items="store.results"
          :page="store.resultsPage"
          :page-size="store.resultsPageSize"
          :status="store.resultsStatus"
          :total="store.resultsTotal"
          @update:changed="store.setResultsChanged"
          @update:page="store.setResultsPage"
        />
      </section>
    </template>
  </div>
</template>
