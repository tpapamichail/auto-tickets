<script setup lang="ts">
import type { PriorityMapping } from '@auto-tickets/shared';
import { computed } from 'vue';

import type { DiscoveryEntry } from '~/stores/discovery';

/**
 * Η αντιστοίχιση προτεραιοτήτων (D31/T75) ως πίνακας γραμμών — ίδιο μοτίβο με
 * το `DepartmentMappingList` (D20), με δύο σκόπιμες διαφορές.
 *
 * ── Η κενή λίστα σημαίνει «όπως πριν», όχι «τίποτα» ──────────────────
 * Χωρίς γραμμές ισχύει το D13: το μοντέλο κρίνει `Normal | Medium | High` και
 * η τιμή πάει αυτούσια στο Desk. Ένας άδειος πίνακας χωρίς εξήγηση θα
 * διαβαζόταν ως «καμία προτεραιότητα» — το ακριβώς αντίθετο.
 *
 * ── Η τιμή επιλέγεται, δεν πληκτρολογείται ───────────────────────────
 * Το `zohoPriority` είναι ελεύθερο κείμενο στο schema, γιατί κάθε org
 * παραμετροποιεί το picklist του. Ένα τυπογραφικό εκεί δεν χαλάει σήμανση —
 * **απορρίπτει κάθε `createTicket`**. Όταν όμως το discovery δεν απαντά ή
 * γυρίζει κενή λίστα, το πεδίο πέφτει σε ελεύθερη εισαγωγή αντί να κλειδώσει:
 * D19 — το «δεν ξέρω» δεν είναι «όχι», και ο έλεγχος γίνεται στο PUT
 * (`PRIORITY_NOT_IN_ORG`).
 */
const props = defineProps<{
  modelValue?: PriorityMapping[];
  discovery: DiscoveryEntry;
}>();

const emit = defineEmits<{
  'update:modelValue': [PriorityMapping[]];
  refresh: [];
}>();

/** Τα όρια του `priorityMappingList()` του T75 — μία γραφή, ίδια μηνύματα. */
const MAX_PRIORITIES = 10;
const KEY_PATTERN = /^[a-z][a-z0-9_-]*$/;

const KEY_FORMAT_MESSAGE =
  'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο ' +
  'πεζά, ψηφία, - ή _';

const rows = computed(() => props.modelValue ?? []);

const isFull = computed(() => rows.value.length >= MAX_PRIORITIES);

/**
 * Το select έχει νόημα μόνο όταν υπάρχει λίστα να διαλέξει κανείς από μέσα.
 * Το `loading` **δεν** αποκλείεται: το store κρατά τις προηγούμενες επιλογές
 * όσο τρέχει μια ανανέωση.
 */
const canSelect = computed(
  () => props.discovery.status !== 'error' && props.discovery.options.length > 0,
);

/** Η λίστα ήρθε, αλλά άδεια: το org δεν εκθέτει picklist ή λείπει scope. */
const isEmptyList = computed(
  () =>
    props.discovery.status !== 'error' && props.discovery.options.length === 0,
);

const selectItems = computed(() =>
  props.discovery.options.map((option) => ({
    label: option.label,
    value: option.value,
    disabled: option.disabled,
  })),
);

/**
 * Τα σφάλματα **ανά γραμμή** — αντίγραφα του zod του T75, ώστε ο χειριστής να
 * μη χρειάζεται round-trip για να μάθει ότι έγραψε `Very Urgent` σε πεδίο που
 * δέχεται slug. Η αλήθεια παραμένει το PUT: τίποτα εδώ δεν μπλοκάρει.
 */
const rowErrors = computed<string[][]>(() => {
  const counts = new Map<string, number>();
  for (const row of rows.value) {
    counts.set(row.key, (counts.get(row.key) ?? 0) + 1);
  }

  return rows.value.map((row) => {
    const messages: string[] = [];

    if (row.key.trim() === '') {
      messages.push(KEY_FORMAT_MESSAGE);
    } else {
      if (row.key.length > 32) {
        messages.push('το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες');
      }
      if (!KEY_PATTERN.test(row.key)) {
        messages.push(KEY_FORMAT_MESSAGE);
      }
      if ((counts.get(row.key) ?? 0) > 1) {
        messages.push('τα key των προτεραιοτήτων πρέπει να είναι μοναδικά');
      }
    }

    if (row.label.trim() === '') {
      messages.push('το όνομα της προτεραιότητας είναι υποχρεωτικό');
    } else if (row.label.length > 60) {
      messages.push(
        'το όνομα της προτεραιότητας δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
      );
    }

    if (row.description.trim() === '') {
      messages.push('η περιγραφή της προτεραιότητας είναι υποχρεωτική');
    } else if (row.description.length > 200) {
      messages.push(
        'η περιγραφή της προτεραιότητας δεν μπορεί να ξεπερνά τους 200 ' +
          'χαρακτήρες',
      );
    }

    if (row.zohoPriority.trim() === '') {
      messages.push('η τιμή της προτεραιότητας στο Zoho Desk είναι υποχρεωτική');
    } else if (row.zohoPriority.length > 60) {
      messages.push(
        'η τιμή της προτεραιότητας στο Zoho Desk δεν μπορεί να ξεπερνά τους ' +
          '60 χαρακτήρες',
      );
    }

    return messages;
  });
});

function emitRows(next: PriorityMapping[]): void {
  emit('update:modelValue', next);
}

function patch(
  index: number,
  field: keyof PriorityMapping,
  value: unknown,
): void {
  emitRows(
    rows.value.map((row, position) =>
      position === index ? { ...row, [field]: String(value ?? '') } : { ...row },
    ),
  );
}

function add(): void {
  emitRows([
    ...rows.value.map((row) => ({ ...row })),
    { key: '', label: '', description: '', zohoPriority: '' },
  ]);
}

function remove(index: number): void {
  emitRows(
    rows.value
      .filter((_row, position) => position !== index)
      .map((row) => ({ ...row })),
  );
}

function move(index: number, delta: number): void {
  const next = rows.value.map((row) => ({ ...row }));
  const target = index + delta;

  if (target < 0 || target >= next.length) {
    return;
  }

  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved as PriorityMapping);
  emitRows(next);
}
</script>

<template>
  <div class="space-y-3">
    <p v-if="rows.length === 0" class="text-sm text-muted">
      Καμία αντιστοίχιση: το μοντέλο κρίνει με Normal, Medium, High όπως τα
      δέχεται το Desk, και η τιμή πάει αυτούσια χωρίς μετάφραση.
    </p>

    <UAlert
      v-if="discovery.status === 'error'"
      color="warning"
      icon="i-lucide-triangle-alert"
      title="Η λίστα προτεραιοτήτων δεν ήρθε"
      :description="`${discovery.error ?? ''} Η τιμή γράφεται με το χέρι — ο έλεγχος θα γίνει στην αποθήκευση.`"
      variant="subtle"
    />

    <UAlert
      v-else-if="isEmptyList"
      color="neutral"
      icon="i-lucide-info"
      title="Ο οργανισμός δεν έδωσε τιμές προτεραιότητας"
      description="Η τιμή γράφεται με το χέρι, ακριβώς όπως τη δέχεται το Zoho Desk — ο έλεγχος θα γίνει στην αποθήκευση."
      variant="subtle"
    />

    <div
      v-for="(row, index) in rows"
      :key="index"
      data-testid="priority-row"
      class="rounded-lg border border-default p-3 space-y-2"
    >
      <div class="flex flex-wrap gap-2">
        <UFormField label="Key" class="w-40">
          <UInput
            :model-value="row.key"
            placeholder="urgent"
            data-testid="priority-key"
            @update:model-value="patch(index, 'key', $event)"
          />
        </UFormField>

        <UFormField label="Όνομα" class="w-48" data-testid="priority-label">
          <UInput
            :model-value="row.label"
            placeholder="Επείγον"
            @update:model-value="patch(index, 'label', $event)"
          />
        </UFormField>

        <UFormField label="Τιμή στο Zoho Desk" class="min-w-56 flex-1">
          <div class="flex gap-1">
            <USelectMenu
              v-if="canSelect"
              :items="selectItems"
              :model-value="row.zohoPriority"
              value-key="value"
              class="flex-1"
              data-testid="priority-select"
              @update:model-value="patch(index, 'zohoPriority', $event)"
            />
            <UInput
              v-else
              :model-value="row.zohoPriority"
              placeholder="π.χ. High"
              class="flex-1"
              data-testid="priority-free-input"
              @update:model-value="patch(index, 'zohoPriority', $event)"
            />
            <UButton
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="discovery.status === 'loading'"
              title="Ξαναφέρε τις τιμές προτεραιότητας από το Zoho Desk"
              variant="ghost"
              data-testid="refresh-priorities"
              @click="emit('refresh')"
            />
          </div>
        </UFormField>

        <div class="flex items-end gap-1">
          <UButton
            color="neutral"
            :disabled="index === 0"
            icon="i-lucide-arrow-up"
            title="Πιο πάνω"
            variant="ghost"
            data-testid="move-up"
            @click="move(index, -1)"
          />
          <UButton
            color="neutral"
            :disabled="index === rows.length - 1"
            icon="i-lucide-arrow-down"
            title="Πιο κάτω"
            variant="ghost"
            data-testid="move-down"
            @click="move(index, 1)"
          />
          <UButton
            color="error"
            icon="i-lucide-trash-2"
            title="Αφαίρεση προτεραιότητας"
            variant="ghost"
            data-testid="remove-priority"
            @click="remove(index)"
          />
        </div>
      </div>

      <UFormField
        label="Περιγραφή"
        help="Πάει αυτούσια στο prompt — από αυτή κρίνει το μοντέλο."
      >
        <UTextarea
          :model-value="row.description"
          :rows="2"
          class="w-full"
          data-testid="priority-description"
          @update:model-value="patch(index, 'description', $event)"
        />
      </UFormField>

      <p
        v-for="message in rowErrors[index]"
        :key="message"
        class="text-sm text-error"
        data-testid="priority-error"
      >
        {{ message }}
      </p>
    </div>

    <div class="flex items-center gap-3">
      <UButton
        color="neutral"
        :disabled="isFull"
        icon="i-lucide-plus"
        label="Προσθήκη προτεραιότητας"
        variant="outline"
        data-testid="add-priority"
        @click="add()"
      />
      <span v-if="isFull" class="text-sm text-muted">
        Δεν μπορούν να οριστούν πάνω από 10 προτεραιότητες.
      </span>
    </div>
  </div>
</template>
