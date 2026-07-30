<script setup lang="ts">
import type { ProcessedMessageStatus } from '@auto-tickets/shared';
import { computed } from 'vue';

import { statusMeta } from '~/utils/triage-display';

/**
 * Το status ενός μηνύματος, με ανθρώπινη ετικέτα και σταθερό χρώμα.
 *
 * Η τιμή του enum μένει στο `title`: ο χειριστής διαβάζει ελληνικά, αλλά όταν
 * χρειαστεί να την αναφέρει ή να φιλτράρει με URL, δεν έχει χαθεί.
 */
const props = defineProps<{
  status: ProcessedMessageStatus;
  size?: 'sm' | 'md' | 'lg';
}>();

const meta = computed(() => statusMeta(props.status));
</script>

<template>
  <UBadge
    :color="meta.color"
    :icon="meta.icon"
    :label="meta.label"
    :size="size ?? 'sm'"
    :title="`status: ${status}`"
    variant="subtle"
  />
</template>
