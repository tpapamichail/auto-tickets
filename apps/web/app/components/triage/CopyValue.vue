<script setup lang="ts">
import { ref } from 'vue';

/**
 * Μια τιμή που ο χειριστής θα χρειαστεί **αλλού** — zohoMessageId, ticket,
 * φάκελος. Δείχνεται ολόκληρη και αντιγράφεται με ένα κλικ, γιατί το
 * επόμενο βήμα γίνεται πάντα σε άλλο εργαλείο (Zoho Mail, Desk).
 */
const props = defineProps<{ value: string; label?: string }>();

const copied = ref(false);

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.value);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    // Χωρίς https ή χωρίς άδεια, το clipboard API δεν υπάρχει. Η τιμή είναι
    // ήδη ορατή και επιλέξιμη — δεν είναι λόγος να σκάσει η σελίδα.
  }
}
</script>

<template>
  <span class="inline-flex items-center gap-1">
    <code class="text-sm break-all">{{ value }}</code>
    <UButton
      :aria-label="`Αντιγραφή ${label ?? value}`"
      :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
      color="neutral"
      size="xs"
      variant="ghost"
      @click="copy"
    />
  </span>
</template>
