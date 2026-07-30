<script setup lang="ts">
import type {
  SettingGroupDefinition,
  SettingsFormField,
} from '@auto-tickets/shared';
import { computed, watch } from 'vue';

import SettingControl from '~/components/settings/SettingControl.vue';
import {
  discoverySourceOf,
  useDiscoveryStore,
  type DiscoveryEntry,
  type DiscoverySource,
} from '~/stores/discovery';

/**
 * Μία κάρτα ανά ομάδα του schema, με τη σειρά του schema.
 *
 * Εδώ —και **μόνο** εδώ— συναντιέται η φόρμα με το discovery: τα πεδία μένουν
 * καθαρά (`SettingControl` δέχεται λίστα, δεν τη ζητά), και οι έξι λίστες
 * ζητούνται μία φορά η καθεμία από το store που τις μοιράζεται.
 *
 * Οι λίστες που εξαρτώνται από άλλη ρύθμιση —φάκελοι και ετικέτες από τον
 * λογαριασμό (D24), τμήματα από τον οργανισμό— ξαναζητούνται μόλις αλλάξει
 * ο **γονέας** τους,
 * πριν σωθεί τίποτα: αλλιώς ο χρήστης που άλλαξε org θα διάλεγε τμήματα του
 * προηγούμενου.
 */
const props = defineProps<{
  group: SettingGroupDefinition;
  fields: SettingsFormField[];
  values: Record<string, unknown>;
  errors: Record<string, string[]>;
}>();

const emit = defineEmits<{ update: [string, unknown] }>();

const discovery = useDiscoveryStore();

/**
 * Ποια πηγή τροφοδοτεί ποιο πεδίο. Η αντιστοίχιση τμημάτων δεν είναι select,
 * αλλά **κάθε γραμμή** της διαλέγει Zoho department — άρα θέλει την ίδια λίστα.
 *
 * Η λίστα κανόνων τακτοποίησης (D28) θέλει **δύο** λίστες ταυτόχρονα — κάθε
 * γραμμή διαλέγει φάκελο ή/και ετικέτα ανάλογα με το disposition της. Αυτή η
 * συνάρτηση δίνει τη **πρώτη** (φάκελοι) — η δεύτερη (ετικέτες) ζει στο
 * `labelSourceOf` παρακάτω, ίδιο μοτίβο με το `discovery`/`labelDiscovery`
 * του `SettingControl`.
 */
function sourceOf(field: SettingsFormField): DiscoverySource | null {
  if (field.control.type === 'department-mapping-list') {
    return 'deskDepartments';
  }
  if (field.control.type === 'skipped-rule-list') {
    return 'mailFolders';
  }
  return discoverySourceOf(field.control.type);
}

/** Η δεύτερη λίστα discovery — μόνο το `skipped-rule-list` τη χρειάζεται. */
function labelSourceOf(field: SettingsFormField): DiscoverySource | null {
  return field.control.type === 'skipped-rule-list' ? 'mailLabels' : null;
}

/** Ο γονέας μιας εξαρτημένης λίστας, από τις τιμές που βλέπει η φόρμα τώρα. */
function paramOf(source: DiscoverySource | null): string | undefined {
  if (source === 'mailFolders' || source === 'mailLabels') {
    return stringOf(props.values.zohoMailAccountId);
  }
  if (source === 'deskDepartments') {
    return stringOf(props.values.zohoDeskOrgId);
  }
  return undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function entryOf(field: SettingsFormField): DiscoveryEntry {
  const source = sourceOf(field);
  if (source === null) {
    return { status: 'idle', options: [], error: null };
  }
  return discovery.entry(source, paramOf(source));
}

function labelEntryOf(field: SettingsFormField): DiscoveryEntry {
  const source = labelSourceOf(field);
  if (source === null) {
    return { status: 'idle', options: [], error: null };
  }
  return discovery.entry(source, paramOf(source));
}

function refresh(field: SettingsFormField): void {
  const source = sourceOf(field);
  if (source !== null) {
    void discovery.refresh(source, paramOf(source));
  }
}

function refreshLabel(field: SettingsFormField): void {
  const source = labelSourceOf(field);
  if (source !== null) {
    void discovery.refresh(source, paramOf(source));
  }
}

/** Οι πηγές που χρειάζεται **αυτή** η ομάδα, με τον γονέα τους. */
const needed = computed(() =>
  props.fields
    .flatMap((field) => [sourceOf(field), labelSourceOf(field)])
    .filter((source): source is DiscoverySource => source !== null)
    .map((source) => ({ source, param: paramOf(source) })),
);

/**
 * Φορτώνει μόλις η ομάδα εμφανιστεί, και ξανά όταν αλλάξει ο γονέας. Δεν
 * περιμένουμε το άνοιγμα του dropdown: χωρίς τη λίστα, το πεδίο θα έδειχνε το
 * αποθηκευμένο **ID** αντί για το όνομα του φακέλου ή του τμήματος.
 */
watch(
  needed,
  (sources) => {
    for (const { source, param } of sources) {
      void discovery.load(source, param);
    }
  },
  { immediate: true, deep: true },
);
</script>

<template>
  <UPageCard :title="group.label" variant="subtle">
    <div class="divide-y divide-default">
      <SettingControl
        v-for="field in fields"
        :key="field.key"
        :field="field"
        :model-value="values[field.key]"
        :errors="errors[field.key] ?? []"
        :discovery="entryOf(field)"
        :label-discovery="labelEntryOf(field)"
        @update:model-value="emit('update', field.key, $event)"
        @refresh="refresh(field)"
        @refresh-label="refreshLabel(field)"
      />
    </div>
  </UPageCard>
</template>
