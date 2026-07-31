<script setup lang="ts">
import type { Disposition, SkippedRule } from '@auto-tickets/shared';
import { computed } from 'vue';

import type { DiscoveryEntry } from '~/stores/discovery';

/**
 * Οι κανόνες τακτοποίησης των SKIPPED (D28) ως πίνακας γραμμών — ίδιο μοτίβο
 * με το `DepartmentMappingList` (D20), με δύο διαφορές:
 *
 * 1. **Δύο discovery λίστες, όχι μία.** Κάθε γραμμή διαλέγει φάκελο *και/ή*
 *    ετικέτα ανάλογα με το `disposition` της, άρα το component χρειάζεται
 *    ταυτόχρονα τη λίστα φακέλων και τη λίστα ετικετών — γι' αυτό δύο props
 *    αντί για ένα `discovery`.
 * 2. **Καμία αναδιάταξη.** Το ταίριασμα το κάνει το LLM σημασιολογικά, ποτέ
 *    first-match· η σειρά των κανόνων δεν έχει νόημα, άρα δεν υπάρχουν
 *    κουμπιά πάνω/κάτω.
 *
 * ── Οι έλεγχοι είναι ανάδραση, όχι validation ─────────────────────────
 * Τα μηνύματα εδώ είναι αντίγραφα του zod του T63/`skippedRule()` και
 * υπάρχουν μόνο για να μη χρειάζεται round-trip στο api για να μάθει ο
 * χειριστής ότι ξέχασε φάκελο σε disposition `move`. Η **αλήθεια** παραμένει
 * το PUT — τίποτα εδώ δεν μπλοκάρει την αποθήκευση, μόνο την προειδοποιεί.
 */
const props = defineProps<{
  modelValue?: SkippedRule[];
  folderDiscovery: DiscoveryEntry;
  labelDiscovery: DiscoveryEntry;
}>();

const emit = defineEmits<{
  'update:modelValue': [SkippedRule[]];
  'refresh-folders': [];
  'refresh-labels': [];
}>();

/** Τα όρια του `skippedRuleList()` του T63 — μία γραφή, ίδια μηνύματα. */
const MAX_RULES = 20;
const KEY_PATTERN = /^[a-z][a-z0-9_-]*$/;
const RESERVED_KEY = 'none';

const KEY_FORMAT_MESSAGE =
  'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο ' +
  'πεζά, ψηφία, - ή _';

const RESERVED_KEY_MESSAGE =
  "το key 'none' είναι δεσμευμένο για το μοντέλο (σημαίνει «κανένας " +
  'κανόνας δεν ταιριάζει») — διάλεξε άλλη τιμή';

/** Ίδιο λεξιλόγιο με το `DISPOSITION_OPTIONS` (D24) — δεν ταξιδεύει στο UI. */
const DISPOSITION_ITEMS: { value: Disposition; label: string }[] = [
  { value: 'move', label: 'Μετακίνηση σε φάκελο' },
  { value: 'label', label: 'Ετικέτα, χωρίς μετακίνηση' },
  { value: 'both', label: 'Και τα δύο' },
];

const EMPTY_RULE: SkippedRule = {
  key: '',
  label: '',
  description: '',
  disposition: 'move',
  folderId: '',
  labelId: '',
  markAsRead: false,
};

const rows = computed(() => props.modelValue ?? []);

const isFull = computed(() => rows.value.length >= MAX_RULES);

function needsFolder(rule: SkippedRule): boolean {
  return rule.disposition === 'move' || rule.disposition === 'both';
}

function needsLabel(rule: SkippedRule): boolean {
  return rule.disposition === 'label' || rule.disposition === 'both';
}

const canSelectFolders = computed(
  () =>
    props.folderDiscovery.status !== 'error' &&
    props.folderDiscovery.options.length > 0,
);

const canSelectLabels = computed(
  () =>
    props.labelDiscovery.status !== 'error' &&
    props.labelDiscovery.options.length > 0,
);

function toItems(discovery: DiscoveryEntry) {
  return discovery.options.map((option) => ({
    label: option.hint ? `${option.label} — ${option.hint}` : option.label,
    value: option.value,
    disabled: option.disabled,
  }));
}

const folderItems = computed(() => toItems(props.folderDiscovery));
const labelItems = computed(() => toItems(props.labelDiscovery));

/**
 * Τα σφάλματα **ανά γραμμή** — ίδιος μηχανισμός με το `DepartmentMappingList`:
 * η μοναδικότητα υπολογίζεται πάνω σε ολόκληρη τη λίστα, σημειωμένη σε κάθε
 * γραμμή που συμμετέχει στη σύγκρουση.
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
    } else if (row.key === RESERVED_KEY) {
      messages.push(RESERVED_KEY_MESSAGE);
    } else {
      if (row.key.length > 32) {
        messages.push('το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες');
      }
      if (!KEY_PATTERN.test(row.key)) {
        messages.push(KEY_FORMAT_MESSAGE);
      }
      if ((counts.get(row.key) ?? 0) > 1) {
        messages.push('τα key των κανόνων πρέπει να είναι μοναδικά');
      }
    }

    if (row.label.trim() === '') {
      messages.push('το όνομα του κανόνα είναι υποχρεωτικό');
    } else if (row.label.length > 60) {
      messages.push('το όνομα του κανόνα δεν μπορεί να ξεπερνά τους 60 χαρακτήρες');
    }

    if (row.description.trim() === '') {
      messages.push('η περιγραφή του κανόνα είναι υποχρεωτική');
    } else if (row.description.length > 200) {
      messages.push(
        'η περιγραφή του κανόνα δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
      );
    }

    if (needsFolder(row) && (row.folderId ?? '').trim() === '') {
      messages.push(`ο κανόνας '${row.key}' χρειάζεται φάκελο (folderId)`);
    }
    if (needsLabel(row) && (row.labelId ?? '').trim() === '') {
      messages.push(`ο κανόνας '${row.key}' χρειάζεται ετικέτα (labelId)`);
    }

    return messages;
  });
});

function emitRows(next: SkippedRule[]): void {
  emit('update:modelValue', next);
}

function patch(index: number, field: keyof SkippedRule, value: unknown): void {
  emitRows(
    rows.value.map((row, position) =>
      position === index ? { ...row, [field]: String(value ?? '') } : { ...row },
    ),
  );
}

function patchMarkAsRead(index: number, value: boolean): void {
  emitRows(
    rows.value.map((row, position) =>
      position === index ? { ...row, markAsRead: value } : { ...row },
    ),
  );
}

function add(): void {
  emitRows([...rows.value.map((row) => ({ ...row })), { ...EMPTY_RULE }]);
}

function remove(index: number): void {
  emitRows(
    rows.value
      .filter((_row, position) => position !== index)
      .map((row) => ({ ...row })),
  );
}
</script>

<template>
  <div class="space-y-3">
    <p v-if="rows.length === 0" class="text-sm text-muted">
      Κανένας κανόνας τακτοποίησης: όλα τα SKIPPED παίρνουν την προεπιλεγμένη
      έκβαση (φάκελο/ετικέτα των παραλειφθέντων).
    </p>

    <UAlert
      v-if="folderDiscovery.status === 'error'"
      color="warning"
      icon="i-lucide-triangle-alert"
      title="Η λίστα φακέλων δεν ήρθε"
      :description="`${folderDiscovery.error ?? ''} Το ID γράφεται με το χέρι — ο έλεγχος θα γίνει στην αποθήκευση.`"
      variant="subtle"
    />

    <UAlert
      v-if="labelDiscovery.status === 'error'"
      color="warning"
      icon="i-lucide-triangle-alert"
      title="Η λίστα ετικετών δεν ήρθε"
      :description="`${labelDiscovery.error ?? ''} Το ID γράφεται με το χέρι — ο έλεγχος θα γίνει στην αποθήκευση.`"
      variant="subtle"
    />

    <div
      v-for="(row, index) in rows"
      :key="index"
      data-testid="rule-row"
      class="rounded-lg border border-default p-3 space-y-2"
    >
      <div class="flex flex-wrap gap-2">
        <UFormField label="Key" class="w-40">
          <UInput
            :model-value="row.key"
            placeholder="advertising"
            data-testid="rule-key"
            @update:model-value="patch(index, 'key', $event)"
          />
        </UFormField>

        <UFormField label="Όνομα" class="w-48">
          <UInput
            :model-value="row.label"
            placeholder="Διαφημιστικά"
            data-testid="rule-label"
            @update:model-value="patch(index, 'label', $event)"
          />
        </UFormField>

        <UFormField label="Έκβαση" class="w-56">
          <USelectMenu
            :items="DISPOSITION_ITEMS"
            :model-value="row.disposition"
            value-key="value"
            data-testid="rule-disposition"
            @update:model-value="patch(index, 'disposition', $event)"
          />
        </UFormField>

        <UFormField
          v-if="needsFolder(row)"
          label="Φάκελος"
          class="min-w-56 flex-1"
          data-testid="rule-folder-field"
        >
          <div class="flex gap-1">
            <USelectMenu
              v-if="canSelectFolders"
              :items="folderItems"
              :model-value="row.folderId"
              value-key="value"
              class="flex-1"
              data-testid="rule-folder-select"
              @update:model-value="patch(index, 'folderId', $event)"
            />
            <UInput
              v-else
              :model-value="row.folderId"
              placeholder="ID φακέλου στο Zoho Mail"
              class="flex-1"
              data-testid="rule-folder-free-input"
              @update:model-value="patch(index, 'folderId', $event)"
            />
            <UButton
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="folderDiscovery.status === 'loading'"
              title="Ξαναφέρε τη λίστα φακέλων από το Zoho Mail"
              variant="ghost"
              data-testid="refresh-rule-folders"
              @click="emit('refresh-folders')"
            />
          </div>
        </UFormField>

        <UFormField
          v-if="needsLabel(row)"
          label="Ετικέτα"
          class="min-w-56 flex-1"
          data-testid="rule-label-field"
        >
          <div class="flex gap-1">
            <USelectMenu
              v-if="canSelectLabels"
              :items="labelItems"
              :model-value="row.labelId"
              value-key="value"
              class="flex-1"
              data-testid="rule-label-select"
              @update:model-value="patch(index, 'labelId', $event)"
            />
            <UInput
              v-else
              :model-value="row.labelId"
              placeholder="ID ετικέτας στο Zoho Mail"
              class="flex-1"
              data-testid="rule-label-free-input"
              @update:model-value="patch(index, 'labelId', $event)"
            />
            <UButton
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="labelDiscovery.status === 'loading'"
              title="Ξαναφέρε τη λίστα ετικετών από το Zoho Mail"
              variant="ghost"
              data-testid="refresh-rule-labels"
              @click="emit('refresh-labels')"
            />
          </div>
        </UFormField>

        <UFormField label="Σήμανση ως διαβασμένο" class="flex items-end">
          <USwitch
            :model-value="row.markAsRead"
            data-testid="rule-mark-as-read"
            @update:model-value="patchMarkAsRead(index, $event)"
          />
        </UFormField>

        <div class="flex items-end">
          <UButton
            color="error"
            icon="i-lucide-trash-2"
            title="Αφαίρεση κανόνα"
            variant="ghost"
            data-testid="remove-rule"
            @click="remove(index)"
          />
        </div>
      </div>

      <UFormField
        label="Περιγραφή"
        help="Πάνω της πατά το ταίριασμα του μοντέλου — αυτή διαβάζει, όχι το key."
      >
        <UTextarea
          :model-value="row.description"
          :rows="2"
          class="w-full"
          data-testid="rule-description"
          @update:model-value="patch(index, 'description', $event)"
        />
      </UFormField>

      <p
        v-for="message in rowErrors[index]"
        :key="message"
        class="text-sm text-error"
        data-testid="rule-error"
      >
        {{ message }}
      </p>
    </div>

    <div class="flex items-center gap-3">
      <UButton
        color="neutral"
        :disabled="isFull"
        icon="i-lucide-plus"
        label="Προσθήκη κανόνα"
        variant="outline"
        data-testid="add-rule"
        @click="add()"
      />
      <span v-if="isFull" class="text-sm text-muted">
        Δεν μπορούν να οριστούν πάνω από 20 κανόνες.
      </span>
    </div>
  </div>
</template>

