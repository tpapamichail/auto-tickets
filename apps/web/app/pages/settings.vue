<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';

import SettingsGroup from '~/components/settings/SettingsGroup.vue';
import { useSettingsStore } from '~/stores/settings';

/**
 * Η φόρμα ρυθμίσεων (T44) — ο λόγος ύπαρξης του admin API (D18): ένα αρύθμιστο
 * σύστημα ρυθμίζεται από εδώ, χωρίς πρόσβαση στο filesystem και χωρίς restart.
 *
 * Ολόκληρη η φόρμα **παράγεται** από το `GET /admin/settings/schema`. Καμία
 * ρύθμιση δεν αναφέρεται με το όνομά της σε αυτό το αρχείο· ό,τι προστεθεί στο
 * `SETTINGS_DEFINITION` του api εμφανίζεται εδώ μόνο του.
 */
useHead({ title: 'Ρυθμίσεις' });

const store = useSettingsStore();
const toast = useToast();

const changeCount = computed(() => store.changedKeys.length);

const leaveMessage =
  'Υπάρχουν αλλαγές που δεν αποθηκεύτηκαν. Θέλεις σίγουρα να φύγεις από τη σελίδα;';

onMounted(() => {
  void store.load();
  window.addEventListener('beforeunload', onUnload);
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onUnload);
});

/** Το κλείσιμο του tab: ο browser δείχνει το δικό του μήνυμα, όχι το δικό μας. */
function onUnload(event: BeforeUnloadEvent): void {
  if (store.isDirty) {
    event.preventDefault();
    event.returnValue = '';
  }
}

/**
 * Πλοήγηση **μέσα** στην εφαρμογή: εδώ ο browser δεν προσφέρει τίποτα, οπότε
 * ρωτάμε εμείς. Μια αλλαγή σε κατώφλι ή folder ID που χάνεται σιωπηλά επειδή
 * ο χειριστής πάτησε «Triage» είναι ακριβώς ό,τι δεν πρέπει να συμβεί.
 */
onBeforeRouteLeave(() => {
  if (!store.isDirty) {
    return true;
  }
  return window.confirm(leaveMessage);
});

async function onSave(): Promise<void> {
  const saved = await store.save();

  if (saved) {
    toast.add({
      title: 'Οι ρυθμίσεις αποθηκεύτηκαν',
      description: store.ready
        ? 'Το σύστημα είναι ρυθμισμένο.'
        : 'Λείπουν ακόμη ρυθμίσεις — δες τι μένει πιο πάνω.',
      color: store.ready ? 'success' : 'warning',
      icon: store.ready ? 'i-lucide-check' : 'i-lucide-triangle-alert',
    });
  }
}
</script>

<template>
  <UPageHeader
    title="Ρυθμίσεις"
    description="Οι λειτουργικές ρυθμίσεις του pipeline. Η αλλαγή τους πιάνει χωρίς restart, εκτός όπου σημειώνεται."
  />

  <div class="mt-6 space-y-4">
    <UAlert
      v-if="store.status === 'error'"
      color="error"
      icon="i-lucide-plug-zap"
      title="Οι ρυθμίσεις δεν φορτώθηκαν"
      :description="store.loadError ?? ''"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="store.load()"
        />
      </template>
    </UAlert>

    <div v-if="store.status === 'loading'" class="space-y-3">
      <USkeleton v-for="index in 3" :key="index" class="h-32 w-full" />
    </div>

    <template v-if="store.status === 'ready'">
      <!--
        Το `problems` έρχεται από το ίδιο `GET /admin/settings` (D18): τι λείπει
        φαίνεται **πριν** ο χειριστής ψάξει ομάδα-ομάδα ποιο πεδίο είναι κενό.
      -->
      <UAlert
        v-if="!store.ready"
        color="warning"
        icon="i-lucide-triangle-alert"
        title="Το σύστημα δεν είναι ρυθμισμένο"
        variant="subtle"
      >
        <template #description>
          <p>Όσο λείπουν αυτά, ο poller δεν σαρώνει και ο worker δεν δουλεύει:</p>
          <ul class="mt-1 list-disc ps-5">
            <li v-for="problem in store.problems" :key="problem.detail">
              <span class="font-medium">{{ problem.setting }}</span> —
              {{ problem.detail }}
            </li>
          </ul>
        </template>
      </UAlert>

      <UAlert
        v-if="store.saveError"
        color="error"
        icon="i-lucide-circle-x"
        title="Η αποθήκευση δεν ολοκληρώθηκε"
        :description="store.saveError"
        variant="subtle"
      />

      <SettingsGroup
        v-for="group in store.groups"
        :key="group.key"
        :group="group"
        :fields="store.fieldsOf(group.key)"
        :values="store.draft"
        :errors="store.fieldErrors"
        @update="store.setValue"
      />

      <!--
        Η μπάρα μένει ορατή στο κάτω μέρος: μια φόρμα οκτώ καρτών θα έκρυβε το
        κουμπί αποθήκευσης κάτω από δύο οθόνες scroll.
      -->
      <div
        class="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t border-default bg-default/95 py-3"
      >
        <span class="text-sm text-muted">
          <template v-if="changeCount === 0">Καμία αλλαγή.</template>
          <template v-else-if="changeCount === 1">
            1 ρύθμιση άλλαξε: {{ store.changedKeys.join(', ') }}
          </template>
          <template v-else>
            {{ changeCount }} ρυθμίσεις άλλαξαν: {{ store.changedKeys.join(', ') }}
          </template>
        </span>

        <div class="flex items-center gap-2">
          <UButton
            color="neutral"
            :disabled="!store.isDirty || store.saveStatus === 'saving'"
            label="Επαναφορά"
            variant="ghost"
            @click="store.reset()"
          />
          <UButton
            color="primary"
            :disabled="!store.isDirty"
            icon="i-lucide-save"
            label="Αποθήκευση"
            :loading="store.saveStatus === 'saving'"
            @click="onSave()"
          />
        </div>
      </div>
    </template>
  </div>
</template>
