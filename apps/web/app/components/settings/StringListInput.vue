<script setup lang="ts">
import { computed } from 'vue';

/**
 * Οι λίστες κειμένου του schema (`blockedDomains`, `dropSenders`) ως tags.
 *
 * Η **μόνη** λογική εδώ είναι η κανονικοποίηση, και είναι ίδια με το
 * `normalizeStringList` του api: trim, πεζά, πέταμα των κενών. Δεν είναι
 * validation —η αλήθεια μένει το PUT— αλλά αν δεν γίνει εδώ, ο χρήστης που
 * γράφει `Spam.Example ` θα έβλεπε τη φόρμα να «αλλάζει μόνη της» μετά την
 * αποθήκευση: ο server θα επέστρεφε άλλη τιμή από αυτή που πληκτρολόγησε.
 */
const props = defineProps<{
  modelValue?: string[];
  placeholder?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [string[]] }>();

const tags = computed(() => props.modelValue ?? []);

function onUpdate(next: unknown): void {
  const values = Array.isArray(next) ? (next as string[]) : [];

  emit(
    'update:modelValue',
    values
      .map((value) => String(value).trim().toLowerCase())
      .filter((value) => value.length > 0),
  );
}
</script>

<template>
  <UInputTags
    :model-value="tags"
    :disabled="disabled"
    :placeholder="placeholder ?? 'πρόσθεσε τιμή και Enter'"
    class="w-full"
    @update:model-value="onUpdate"
  />
</template>
