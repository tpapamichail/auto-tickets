<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';

import ReplayRunCard from '~/components/replay/ReplayRunCard.vue';
import ReplayRunForm from '~/components/replay/ReplayRunForm.vue';
import { useDiscoveryStore } from '~/stores/discovery';
import { useReplayStore } from '~/stores/replay';

/**
 * Το replay lab (D34): εδώ στήνεται το πείραμα και εδώ φαίνεται η λίστα των
 * προηγούμενων. Η πρόοδος έρχεται με polling — κανένα websocket (D22) — και
 * **μόνο** όσο υπάρχει run που τρέχει.
 */
useHead({ title: 'Replay' });

const store = useReplayStore();
const discovery = useDiscoveryStore();
const router = useRouter();

onMounted(() => {
  // Το schema δίνει ετικέτες και όρια στη φόρμα· η λίστα δίνει την εικόνα.
  void store.loadForm();
  void store.loadRuns(1);
});

/** Το polling ζει όσο ζει ένα ενεργό run — ούτε λεπτό παραπάνω. */
watch(
  () => store.hasActiveRun,
  (active) => {
    if (active) {
      store.startRunsPolling();
    } else {
      store.stopRunsPolling();
    }
  },
);

onBeforeUnmount(() => store.stopRunsPolling());

/** Η λίστα μοντέλων φορτώνεται on-demand, με το κουμπί της φόρμας (D23). */
const models = computed(() => discovery.entry('llmModels'));

async function submit(): Promise<void> {
  const id = await store.createRun();

  // Το πείραμα ξεκίνησε: η σελίδα του είναι το μόνο μέρος όπου φαίνεται η
  // πρόοδός του. Αν δεν ξεκίνησε, το μήνυμα του `409`/`422` μένει στη φόρμα.
  if (id !== null) {
    await router.push(`/replay/${id}`);
  }
}

const totalPages = computed(() =>
  Math.max(1, Math.ceil(store.runsTotal / store.runsPageSize)),
);
</script>

<template>
  <div class="space-y-6">
    <UPageHeader
      description="Δοκίμασε prompt, μοντέλο και κατώφλια πάνω στο χθες — πριν αγγίξουν το αύριο."
      title="Replay lab"
    />

    <UAlert
      v-if="store.formStatus === 'error'"
      color="error"
      :description="store.formError ?? ''"
      icon="i-lucide-plug-zap"
      title="Οι ρυθμίσεις δεν φορτώθηκαν — η φόρμα δεν ξέρει τι κληρονομεί"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="store.loadForm()"
        />
      </template>
    </UAlert>

    <ReplayRunForm
      :active-run-id="store.conflictRunId"
      :create-error="store.createError"
      :create-status="store.createStatus"
      :fields="store.overrideFields"
      :filters="store.filters"
      :models="models"
      :overrides="store.overrides"
      :preview="store.preview"
      :preview-error="store.previewError"
      :preview-status="store.previewStatus"
      :unmatched-keys="store.unmatchedOverrideKeys"
      @preview="store.runPreview()"
      @refresh-models="discovery.refresh('llmModels')"
      @submit="submit()"
      @update:filter="store.setFilter($event)"
      @update:override="store.setOverride"
    />

    <section class="space-y-3">
      <h2 class="text-lg font-semibold">Προηγούμενα πειράματα</h2>

      <UAlert
        v-if="store.runsStatus === 'error'"
        color="error"
        :description="store.runsError ?? ''"
        icon="i-lucide-plug-zap"
        title="Η λίστα δεν φορτώθηκε"
        variant="subtle"
      >
        <template #actions>
          <UButton
            color="error"
            label="Δοκίμασε ξανά"
            variant="outline"
            @click="store.loadRuns()"
          />
        </template>
      </UAlert>

      <div
        v-else-if="store.runsStatus === 'loading' && store.runs.length === 0"
        class="space-y-3"
      >
        <USkeleton class="h-32 w-full" />
      </div>

      <div v-else-if="store.runs.length === 0" class="py-6 text-center">
        <p class="font-medium">Κανένα πείραμα ακόμη.</p>
        <p class="text-sm text-muted">
          Στήσε το πρώτο από τη φόρμα παραπάνω — η προεπισκόπηση δεν κοστίζει
          τίποτα.
        </p>
      </div>

      <div v-else class="space-y-3">
        <ReplayRunCard
          v-for="item in store.runs"
          :key="item.id"
          :config-labels="store.overrideLabels"
          :run="item"
          :to="`/replay/${item.id}`"
        />
      </div>

      <div v-if="totalPages > 1" class="flex justify-end">
        <UPagination
          :items-per-page="store.runsPageSize"
          :page="store.runsPage"
          :total="store.runsTotal"
          @update:page="store.loadRuns($event)"
        />
      </div>
    </section>
  </div>
</template>
