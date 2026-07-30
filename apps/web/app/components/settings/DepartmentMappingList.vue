<script setup lang="ts">
import type { DepartmentMapping } from '@auto-tickets/shared';
import { computed } from 'vue';

import type { DiscoveryEntry } from '~/stores/discovery';

/**
 * Η αντιστοίχιση τμημάτων (D20/T37) ως πίνακας γραμμών.
 *
 * ── Οι έλεγχοι είναι **ανάδραση**, όχι validation ────────────────────
 * Τα μηνύματα εδώ είναι αντίγραφα του zod του T37 και υπάρχουν για έναν λόγο:
 * να μη χρειάζεται round-trip στο api για να μάθει ο χειριστής ότι έγραψε
 * `Support Team` σε πεδίο που δέχεται slug. Η **αλήθεια** παραμένει το PUT —
 * γι' αυτό τίποτα εδώ δεν μπλοκάρει την αποθήκευση, μόνο την προειδοποιεί.
 *
 * ── Το ID επιλέγεται, δεν πληκτρολογείται ────────────────────────────
 * Το `zohoDepartmentId` είναι δεκαοκταψήφιο και αλλάζει ανά οργανισμό (D14).
 * Όταν όμως το discovery δεν απαντά, το πεδίο πέφτει σε ελεύθερη εισαγωγή αντί
 * να κλειδώσει: πνεύμα D19 — το `unreachable` δεν μπλοκάρει, αλλιώς λάθος
 * credentials θα έκαναν αδύνατη τη διόρθωσή τους.
 */
const props = defineProps<{
  modelValue?: DepartmentMapping[];
  discovery: DiscoveryEntry;
}>();

const emit = defineEmits<{
  'update:modelValue': [DepartmentMapping[]];
  refresh: [];
}>();

/** Τα όρια του `departmentMapping()` του T37 — μία γραφή, ίδια μηνύματα. */
const MAX_DEPARTMENTS = 20;
const KEY_PATTERN = /^[a-z][a-z0-9_-]*$/;

const KEY_FORMAT_MESSAGE =
  'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο ' +
  'πεζά, ψηφία, - ή _';

const rows = computed(() => props.modelValue ?? []);

const isFull = computed(() => rows.value.length >= MAX_DEPARTMENTS);

/**
 * Το select έχει νόημα μόνο όταν υπάρχει λίστα να διαλέξει κανείς από μέσα.
 * Το `loading` **δεν** αποκλείεται: το store κρατά τις προηγούμενες επιλογές
 * όσο τρέχει μια ανανέωση, και ένα select που γίνεται πεδίο κειμένου κάθε φορά
 * που πατιέται το refresh είναι χειρότερο από ένα select με λίγο παλιά λίστα.
 */
const canSelect = computed(
  () => props.discovery.status !== 'error' && props.discovery.options.length > 0,
);

const selectItems = computed(() =>
  props.discovery.options.map((option) => ({
    label: option.hint ? `${option.label} — ${option.hint}` : option.label,
    value: option.value,
    disabled: option.disabled,
  })),
);

/**
 * Τα σφάλματα **ανά γραμμή**. Η μοναδικότητα υπολογίζεται πάνω σε ολόκληρη τη
 * λίστα και σημειώνεται σε **κάθε** γραμμή που συμμετέχει στη σύγκρουση — ένα
 * σφάλμα σε μία μόνο από τις δύο θα έστελνε τον χειριστή να διορθώσει τη λάθος.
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
        messages.push('τα key των τμημάτων πρέπει να είναι μοναδικά');
      }
    }

    if (row.label.trim() === '') {
      messages.push('το όνομα του τμήματος είναι υποχρεωτικό');
    } else if (row.label.length > 60) {
      messages.push('το όνομα του τμήματος δεν μπορεί να ξεπερνά τους 60 χαρακτήρες');
    }

    if (row.description.trim() === '') {
      messages.push('η περιγραφή του τμήματος είναι υποχρεωτική');
    } else if (row.description.length > 200) {
      messages.push(
        'η περιγραφή του τμήματος δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
      );
    }

    if (row.zohoDepartmentId.trim() === '') {
      messages.push('το id του τμήματος στο Zoho Desk είναι υποχρεωτικό');
    }

    return messages;
  });
});

function emitRows(next: DepartmentMapping[]): void {
  emit('update:modelValue', next);
}

function patch(
  index: number,
  field: keyof DepartmentMapping,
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
    { key: '', label: '', description: '', zohoDepartmentId: '' },
  ]);
}

function remove(index: number): void {
  emitRows(
    rows.value.filter((_row, position) => position !== index).map((row) => ({
      ...row,
    })),
  );
}

function move(index: number, delta: number): void {
  const next = rows.value.map((row) => ({ ...row }));
  const target = index + delta;

  if (target < 0 || target >= next.length) {
    return;
  }

  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved as DepartmentMapping);
  emitRows(next);
}
</script>

<template>
  <div class="space-y-3">
    <p v-if="rows.length === 0" class="text-sm text-muted">
      Καμία αντιστοίχιση: κάθε ticket πηγαίνει στο προεπιλεγμένο τμήμα και το
      μοντέλο δεν βλέπει καθόλου πεδίο τμήματος.
    </p>

    <UAlert
      v-if="discovery.status === 'error'"
      color="warning"
      icon="i-lucide-triangle-alert"
      title="Η λίστα τμημάτων δεν ήρθε"
      :description="`${discovery.error ?? ''} Το ID γράφεται με το χέρι — ο έλεγχος θα γίνει στην αποθήκευση.`"
      variant="subtle"
    />

    <div
      v-for="(row, index) in rows"
      :key="index"
      data-testid="department-row"
      class="rounded-lg border border-default p-3 space-y-2"
    >
      <div class="flex flex-wrap gap-2">
        <UFormField label="Key" class="w-40">
          <UInput
            :model-value="row.key"
            placeholder="support"
            data-testid="department-key"
            @update:model-value="patch(index, 'key', $event)"
          />
        </UFormField>

        <UFormField label="Όνομα" class="w-48">
          <UInput
            :model-value="row.label"
            placeholder="Υποστήριξη"
            data-testid="department-label"
            @update:model-value="patch(index, 'label', $event)"
          />
        </UFormField>

        <UFormField label="Zoho department" class="min-w-56 flex-1">
          <div class="flex gap-1">
            <USelectMenu
              v-if="canSelect"
              :items="selectItems"
              :model-value="row.zohoDepartmentId"
              value-key="value"
              class="flex-1"
              data-testid="department-select"
              @update:model-value="patch(index, 'zohoDepartmentId', $event)"
            />
            <UInput
              v-else
              :model-value="row.zohoDepartmentId"
              placeholder="ID τμήματος στο Zoho Desk"
              class="flex-1"
              data-testid="department-free-input"
              @update:model-value="patch(index, 'zohoDepartmentId', $event)"
            />
            <UButton
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="discovery.status === 'loading'"
              title="Ξαναφέρε τη λίστα τμημάτων από το Zoho Desk"
              variant="ghost"
              data-testid="refresh-departments"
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
            title="Αφαίρεση τμήματος"
            variant="ghost"
            data-testid="remove-department"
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
          data-testid="department-description"
          @update:model-value="patch(index, 'description', $event)"
        />
      </UFormField>

      <p
        v-for="message in rowErrors[index]"
        :key="message"
        class="text-sm text-error"
        data-testid="department-error"
      >
        {{ message }}
      </p>
    </div>

    <div class="flex items-center gap-3">
      <UButton
        color="neutral"
        :disabled="isFull"
        icon="i-lucide-plus"
        label="Προσθήκη τμήματος"
        variant="outline"
        data-testid="add-department"
        @click="add()"
      />
      <span v-if="isFull" class="text-sm text-muted">
        Δεν μπορούν να οριστούν πάνω από 20 τμήματα.
      </span>
    </div>
  </div>
</template>
