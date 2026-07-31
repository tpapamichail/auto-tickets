<script setup lang="ts">
import type {
  DepartmentMapping,
  PriorityMapping,
  SettingsFormField,
  SkippedRule,
} from '@auto-tickets/shared';
import { computed } from 'vue';

import DepartmentMappingList from '~/components/settings/DepartmentMappingList.vue';
import PriorityMappingList from '~/components/settings/PriorityMappingList.vue';
import SkippedRuleList from '~/components/settings/SkippedRuleList.vue';
import StringListInput from '~/components/settings/StringListInput.vue';
import { discoverySourceOf, type DiscoveryEntry } from '~/stores/discovery';

const IDLE_DISCOVERY: DiscoveryEntry = { status: 'idle', options: [], error: null };

/**
 * Ένα πεδίο της φόρμας, **παραγόμενο** από το schema (T26/T31).
 *
 * Το component δεν ξέρει καμία ρύθμιση με το όνομά της: ό,τι δείχνει —ετικέτα,
 * βοήθεια, τύπος control, όρια, αν είναι υποχρεωτική, αν θέλει restart— έρχεται
 * από το `SettingsFormField`. Μια νέα ρύθμιση στο `SETTINGS_DEFINITION`
 * εμφανίζεται εδώ χωρίς να αλλάξει γραμμή στο web.
 *
 * Τα δεδομένα του discovery **δίνονται**, δεν φορτώνονται από εδώ: έτσι το
 * dispatch μένει καθαρή συνάρτηση του `control.type` και το κόστος των έξι
 * λιστών το διαχειρίζεται ένα σημείο (το `SettingsGroup`), όχι τριάντα πεδία.
 */
const props = defineProps<{
  field: SettingsFormField;
  modelValue?: unknown;
  errors?: string[];
  discovery: DiscoveryEntry;
  /**
   * Δεύτερη λίστα discovery — μόνο το `skipped-rule-list` (D28) τη χρειάζεται:
   * κάθε γραμμή διαλέγει φάκελο *και* ετικέτα ανάλογα με το disposition της,
   * άρα το `discovery` (φάκελοι) δεν αρκεί μόνο του.
   */
  labelDiscovery?: DiscoveryEntry;
}>();

const emit = defineEmits<{
  'update:modelValue': [unknown];
  refresh: [];
  'refresh-label': [];
}>();

const control = computed(() => props.field.control);

/**
 * `true` μόνο για τα έξι discovery-backed select — τα υπόλοιπα controls δεν
 * έχουν πηγή. Το `choice` έχει δικό του branch (D24): οι επιλογές του δεν
 * έρχονται από discovery, οπότε `discoverySourceOf` του δίνει `null`.
 */
const isSelect = computed(() => discoverySourceOf(control.value.type) !== null);

const canSelect = computed(
  () =>
    props.discovery.status !== 'error' && props.discovery.options.length > 0,
);

const selectItems = computed(() =>
  props.discovery.options.map((option) => ({
    label: option.hint ? `${option.label} — ${option.hint}` : option.label,
    value: option.value,
    disabled: option.disabled,
  })),
);

const bounds = computed(() =>
  control.value.type === 'number'
    ? {
        min: control.value.min,
        max: control.value.max,
        step: control.value.step,
      }
    : {},
);

/**
 * Οι επιλογές του `choice` (D24: move/label/both) ζουν **μέσα** στο control,
 * όχι στο discovery — δεν υπάρχει δίκτυο να αποτύχει, ούτε φόρτωση.
 */
const choiceItems = computed(() =>
  control.value.type === 'choice'
    ? control.value.options.map((option) => ({
        label: option.label,
        value: option.value,
      }))
    : [],
);

/** Κενό string = απούσα τιμή — ίδιος κανόνας με το `requireSetting` του api. */
const isMissing = computed(() => {
  if (!props.field.required) {
    return false;
  }
  const value = props.modelValue;
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  );
});

const stringValue = computed(() =>
  typeof props.modelValue === 'string' ? props.modelValue : '',
);

const listValue = computed(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as string[]) : [],
);

const departmentsValue = computed(() =>
  Array.isArray(props.modelValue)
    ? (props.modelValue as DepartmentMapping[])
    : [],
);

const prioritiesValue = computed(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as PriorityMapping[]) : [],
);

const skippedRulesValue = computed(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as SkippedRule[]) : [],
);

const effectiveLabelDiscovery = computed(
  () => props.labelDiscovery ?? IDLE_DISCOVERY,
);

const numberValue = computed(() =>
  typeof props.modelValue === 'number' ? props.modelValue : undefined,
);

const booleanValue = computed(() => props.modelValue === true);

function update(value: unknown): void {
  emit('update:modelValue', value);
}
</script>

<template>
  <div class="space-y-1 py-3">
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-sm font-medium">{{ field.label }}</span>

      <UBadge
        v-if="field.required"
        color="neutral"
        label="υποχρεωτικό"
        size="sm"
        variant="subtle"
      />
      <UBadge
        v-if="field.restartRequired"
        color="warning"
        icon="i-lucide-power"
        label="απαιτεί επανεκκίνηση"
        size="sm"
        :title="`Η αλλαγή του ${field.env} πιάνει μόνο μετά από restart.`"
        variant="subtle"
      />
      <UBadge
        v-if="isMissing"
        color="warning"
        icon="i-lucide-triangle-alert"
        label="λείπει"
        size="sm"
        title="Χωρίς αυτή τη ρύθμιση το σύστημα μένει αρύθμιστο."
        variant="subtle"
        data-testid="control-missing"
      />
    </div>

    <p v-if="field.help" class="text-sm text-muted">{{ field.help }}</p>

    <!-- ── Το dispatch: ένα control ανά `control.type` του schema ── -->
    <div class="pt-1">
      <USwitch
        v-if="control.type === 'boolean'"
        :model-value="booleanValue"
        data-testid="control-boolean"
        @update:model-value="update($event)"
      />

      <UInputNumber
        v-else-if="control.type === 'number'"
        :model-value="numberValue"
        v-bind="bounds"
        class="w-56"
        data-testid="control-number"
        @update:model-value="update($event)"
      />

      <StringListInput
        v-else-if="control.type === 'string-list'"
        :model-value="listValue"
        data-testid="control-string-list"
        @update:model-value="update($event)"
      />

      <DepartmentMappingList
        v-else-if="control.type === 'department-mapping-list'"
        :model-value="departmentsValue"
        :discovery="discovery"
        data-testid="control-department-mapping-list"
        @update:model-value="update($event)"
        @refresh="emit('refresh')"
      />

      <PriorityMappingList
        v-else-if="control.type === 'priority-mapping-list'"
        :model-value="prioritiesValue"
        :discovery="discovery"
        data-testid="control-priority-mapping-list"
        @update:model-value="update($event)"
        @refresh="emit('refresh')"
      />

      <SkippedRuleList
        v-else-if="control.type === 'skipped-rule-list'"
        :model-value="skippedRulesValue"
        :folder-discovery="discovery"
        :label-discovery="effectiveLabelDiscovery"
        data-testid="control-skipped-rule-list"
        @update:model-value="update($event)"
        @refresh-folders="emit('refresh')"
        @refresh-labels="emit('refresh-label')"
      />

      <!--
        `choice` (D24): κλειστό σύνολο τιμών γνωστό από το schema, όχι από
        discovery — δικό του, απλό branch. Ένα generalized select που να
        καλύπτει και discovery-based select και στατικό `choice` θα εξυπηρετούσε
        δύο ασύμβατες περιπτώσεις (loading/error/refresh δεν έχουν νόημα εδώ).
      -->
      <USelectMenu
        v-else-if="control.type === 'choice'"
        :items="choiceItems"
        :model-value="stringValue"
        value-key="value"
        class="max-w-xl"
        data-testid="control-choice"
        @update:model-value="update($event)"
      />

      <div v-else-if="isSelect" class="flex max-w-xl gap-1">
        <USelectMenu
          v-if="canSelect"
          :items="selectItems"
          :model-value="stringValue"
          value-key="value"
          class="flex-1"
          data-testid="control-select"
          @update:model-value="update($event)"
        />
        <UInput
          v-else
          :model-value="stringValue"
          :placeholder="`τιμή για το ${field.env}`"
          class="flex-1"
          data-testid="control-select-free"
          @update:model-value="update($event)"
        />
        <UButton
          color="neutral"
          icon="i-lucide-refresh-cw"
          :loading="discovery.status === 'loading'"
          title="Ξαναφέρε τη λίστα"
          variant="ghost"
          data-testid="control-refresh"
          @click="emit('refresh')"
        />
      </div>

      <UInput
        v-else
        :model-value="stringValue"
        class="max-w-xl w-full"
        data-testid="control-text"
        @update:model-value="update($event)"
      />
    </div>

    <!--
      Η αποτυχία του discovery είναι **προειδοποίηση**, όχι σφάλμα του πεδίου:
      η τιμή γράφεται κανονικά και ο έλεγχος γίνεται στο PUT (πνεύμα D19).
    -->
    <p
      v-if="isSelect && discovery.status === 'error'"
      class="text-sm text-warning"
    >
      {{ discovery.error }} Η τιμή γράφεται με το χέρι — ο έλεγχος θα γίνει
      στην αποθήκευση.
    </p>

    <p
      v-for="message in errors ?? []"
      :key="message"
      class="text-sm text-error"
      data-testid="control-error"
    >
      {{ message }}
    </p>
  </div>
</template>
