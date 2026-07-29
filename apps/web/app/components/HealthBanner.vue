<script setup lang="ts">
import { useHealthStore } from '~/stores/health';

/**
 * Το καθολικό banner κατάστασης (D18/D22).
 *
 * Στο `ok` δεν φαίνεται τίποτα — ένα μόνιμο «όλα καλά» εκπαιδεύει τον χειριστή
 * να αγνοεί τη γραμμή, δηλαδή ακυρώνει το banner ακριβώς όταν χρειάζεται.
 */
const health = useHealthStore();

const missingKeysLabel = computed(() => health.missingKeys.join(', '));
</script>

<template>
  <UAlert
    v-if="health.status === 'unconfigured'"
    color="warning"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    title="Το σύστημα δεν είναι ρυθμισμένο"
    class="rounded-none"
  >
    <template #description>
      <p>
        Λείπουν ρυθμίσεις:
        <span class="font-medium">{{ missingKeysLabel }}</span>
      </p>
      <p class="mt-1">
        <ULink to="/settings" class="underline">
          Συμπλήρωσέ τες στις Ρυθμίσεις
        </ULink>
        — το pipeline δεν επεξεργάζεται μηνύματα μέχρι τότε.
      </p>
    </template>
  </UAlert>

  <UAlert
    v-else-if="health.status === 'down'"
    color="error"
    variant="subtle"
    icon="i-lucide-plug-zap"
    title="Το backend δεν αποκρίνεται"
    description="Δεν φτάνει απάντηση από το /health/ready. Ό,τι βλέπεις μπορεί να είναι παλιό."
    class="rounded-none"
  />
</template>
