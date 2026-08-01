<script setup lang="ts">
import type {
  ApproveActionRequest,
  ClassificationCategory,
  ClassificationResult,
  DepartmentMapping,
  OperatorActionField,
  PriorityMapping,
} from '@auto-tickets/shared';
import {
  CLASSIFICATION_CATEGORIES,
  CLASSIFICATION_PRIORITIES,
} from '@auto-tickets/shared';
import { computed, ref, watch } from 'vue';

/**
 * Ο διάλογος του approve (D33): η κρίση του μοντέλου ως **αφετηρία**, οι
 * διορθώσεις του χειριστή ως υπερίσχυση.
 *
 * ── Τι εμφανίζεται και τι όχι ────────────────────────────────────────
 * Το **τμήμα** εμφανίζεται μόνο όταν υπάρχει λίστα τμημάτων: κενή λίστα
 * σημαίνει «όπως πριν» (D20) — ισχύει το προεπιλεγμένο τμήμα και δεν υπάρχει
 * τίποτα να διαλέξει κανείς. Η **προτεραιότητα** εμφανίζεται *πάντα*, και εδώ
 * η συμμετρία σπάει σκόπιμα: με κενή λίστα (D31) δεν εξαφανίζεται η επιλογή —
 * ισχύει το enum του D13 (`Normal | Medium | High`), που φτάνει αυτούσιο στο
 * Desk. Το api ζητά `priorityKey` σε κάθε περίπτωση, γιατί το `POST /tickets`
 * απαιτεί προτεραιότητα και δεν υπάρχει «προεπιλεγμένη» να πέσουμε πάνω της.
 *
 * ── Keys, ποτέ Zoho ids ──────────────────────────────────────────────
 * Οι επιλογές δείχνουν το `label` και ταξιδεύουν ως `key` — το `zohoDepartmentId`
 * και το `zohoPriority` δεν φτάνουν ποτέ στα μάτια του χειριστή ούτε στο σώμα
 * του αιτήματος· η μετάφραση γίνεται στο api με τους resolvers του act stage.
 *
 * ── Ο έλεγχος εδώ δεν είναι σύνορο ───────────────────────────────────
 * Το κλειδωμένο submit προλαβαίνει οπτικά το `422` του api· η αλήθεια μένει
 * εκεί, και ό,τι απαντήσει δείχνεται αυτούσιο μέσα στον διάλογο.
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    /** Η τελευταία κρίση του μοντέλου — `null` σε blocked/breaker. */
    classification: ClassificationResult | null;
    /** Το θέμα του email, ως τελευταίο καταφύγιο για το θέμα του ticket. */
    subject: string;
    departments: readonly DepartmentMapping[];
    priorities: readonly PriorityMapping[];
    busy?: boolean;
    error?: string | null;
    missing?: readonly OperatorActionField[];
  }>(),
  { busy: false, error: null, missing: () => [] },
);

const emit = defineEmits<{
  'update:open': [boolean];
  submit: [ApproveActionRequest];
}>();

/** Μία γραμμή ενός `USelect` — `value` πάντα `string`, ποτέ literal union. */
interface SelectItem {
  value: string;
  label: string;
}

const category = ref('');
const departmentKey = ref('');
const priorityKey = ref('');
const subjectDraft = ref('');

const showsDepartment = computed(() => props.departments.length > 0);

/**
 * Ρητά `string` και όχι το literal union: το `category` είναι **κενό** μέχρι
 * να διαλέξει ο χειριστής (χωρίς κρίση του μοντέλου), και ο στενός τύπος δεν
 * έχει τιμή για το «τίποτα ακόμη». Η στένωση γίνεται στην αποστολή.
 */
const categoryItems = computed<SelectItem[]>(() =>
  CLASSIFICATION_CATEGORIES.map((value) => ({ value, label: value })),
);

const departmentItems = computed<SelectItem[]>(() =>
  props.departments.map((entry) => ({
    value: entry.key,
    label: entry.label || entry.key,
  })),
);

/**
 * Με ρυθμισμένη λίστα, τα `key` της· χωρίς αυτήν, το enum του D13 — που είναι
 * ακριβώς το picklist που δέχεται το Desk όταν δεν υπάρχει αντιστοίχιση.
 */
const priorityItems = computed<SelectItem[]>(() =>
  props.priorities.length > 0
    ? props.priorities.map((entry) => ({
        value: entry.key,
        label: entry.label || entry.key,
      }))
    : CLASSIFICATION_PRIORITIES.map((value) => ({ value, label: value })),
);

const hasJudgment = computed(() => props.classification !== null);

const canSubmit = computed(
  () =>
    !props.busy &&
    category.value !== '' &&
    priorityKey.value !== '' &&
    (!showsDepartment.value || departmentKey.value !== ''),
);

function missingField(field: OperatorActionField): boolean {
  return props.missing.includes(field);
}

/**
 * Κάθε άνοιγμα ξαναδιαβάζει την κρίση. Χωρίς αυτό, ένας διάλογος που έκλεισε
 * με `422` θα ξανάνοιγε με ό,τι είχε γράψει ο χειριστής πριν από δύο μηνύματα.
 */
watch(
  () => [props.open, props.classification] as const,
  ([open]) => {
    if (!open) {
      return;
    }

    const judgment = props.classification;

    category.value = judgment?.category ?? '';
    departmentKey.value = judgment?.department ?? '';
    priorityKey.value = judgment?.priority ?? '';
    subjectDraft.value = judgment?.suggestedSubject || props.subject;
  },
  { immediate: true },
);

function close(): void {
  emit('update:open', false);
}

/**
 * Στο σώμα μπαίνει **μόνο** ό,τι έχει τιμή και εμφανίζεται στη φόρμα: το zod
 * του api είναι `strict()` και κάθε κλειδί που δεν αναγνωρίζει (ή κενή
 * συμβολοσειρά σε πεδίο `min(1)`) απαντά `400`.
 */
function submit(): void {
  if (!canSubmit.value) {
    return;
  }

  const request: ApproveActionRequest = {
    category: category.value as ClassificationCategory,
    ...(showsDepartment.value && departmentKey.value !== ''
      ? { departmentKey: departmentKey.value }
      : {}),
    priorityKey: priorityKey.value,
    ...(subjectDraft.value.trim() !== ''
      ? { subjectOverride: subjectDraft.value.trim() }
      : {}),
  };

  emit('submit', request);
}
</script>

<template>
  <UModal
    :open="open"
    title="Δημιουργία ticket από αυτό το μήνυμα"
    description="Τα πεδία έρχονται από την κρίση του μοντέλου και είναι επεξεργάσιμα. Το ticket δημιουργείται στο Zoho Desk με τη στιγμιαία ανάγνωση του email."
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div class="space-y-4">
        <UAlert
          v-if="!hasJudgment"
          color="warning"
          icon="i-lucide-triangle-alert"
          title="Δεν υπάρχει κρίση του μοντέλου για αυτό το μήνυμα"
          description="Τα πεδία είναι κενά και υποχρεωτικά — συμπλήρωσέ τα για να δημιουργηθεί το ticket."
          variant="subtle"
          data-testid="approve-no-judgment"
        />

        <UAlert
          v-if="error"
          color="error"
          icon="i-lucide-octagon-alert"
          title="Η ενέργεια δεν εκτελέστηκε"
          :description="error"
          variant="subtle"
          data-testid="approve-error"
        />

        <UFormField label="Κατηγορία" required>
          <USelect
            v-model="category"
            :items="categoryItems"
            class="w-full"
            placeholder="Διάλεξε κατηγορία"
            value-key="value"
            data-testid="approve-category"
          />
          <p
            v-if="missingField('category')"
            class="mt-1 text-sm text-error"
            data-testid="approve-missing-category"
          >
            Το api ζήτησε ρητά αυτό το πεδίο.
          </p>
        </UFormField>

        <UFormField v-if="showsDepartment" label="Τμήμα" required>
          <USelect
            v-model="departmentKey"
            :items="departmentItems"
            class="w-full"
            placeholder="Διάλεξε τμήμα"
            value-key="value"
            data-testid="approve-department"
          />
          <p
            v-if="missingField('departmentKey')"
            class="mt-1 text-sm text-error"
            data-testid="approve-missing-departmentKey"
          >
            Το api ζήτησε ρητά αυτό το πεδίο.
          </p>
        </UFormField>
        <p v-else class="text-sm text-muted" data-testid="approve-no-department">
          Δεν υπάρχει λίστα τμημάτων στις ρυθμίσεις: το ticket πηγαίνει στο
          προεπιλεγμένο τμήμα, όπως και στην pipeline.
        </p>

        <UFormField
          label="Προτεραιότητα"
          required
          :help="
            priorities.length === 0
              ? 'Δεν υπάρχει αντιστοίχιση προτεραιοτήτων στις ρυθμίσεις: η τιμή πάει αυτούσια στο Zoho Desk.'
              : undefined
          "
        >
          <USelect
            v-model="priorityKey"
            :items="priorityItems"
            class="w-full"
            placeholder="Διάλεξε προτεραιότητα"
            value-key="value"
            data-testid="approve-priority"
          />
          <p
            v-if="missingField('priorityKey')"
            class="mt-1 text-sm text-error"
            data-testid="approve-missing-priorityKey"
          >
            Το api ζήτησε ρητά αυτό το πεδίο.
          </p>
        </UFormField>

        <UFormField
          label="Θέμα του ticket"
          help="Ό,τι γράψεις εδώ υπερισχύει της πρότασης του μοντέλου."
        >
          <UInput
            v-model="subjectDraft"
            class="w-full"
            data-testid="approve-subject"
          />
        </UFormField>
      </div>
    </template>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          label="Άκυρο"
          variant="ghost"
          data-testid="approve-cancel"
          @click="close()"
        />
        <UButton
          color="primary"
          :disabled="!canSubmit"
          icon="i-lucide-ticket"
          label="Δημιουργία ticket"
          :loading="busy"
          data-testid="approve-submit"
          @click="submit()"
        />
      </div>
    </template>
  </UModal>
</template>
