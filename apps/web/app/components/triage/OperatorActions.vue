<script setup lang="ts">
import type {
  OperatorActionType,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';
import { computed, ref } from 'vue';

/**
 * Τα τρία κουμπιά του D33 — **μόνο** πάνω σε `NEEDS_REVIEW`.
 *
 * ── Το UI δεν είναι σύνορο ───────────────────────────────────────────
 * Ο guard των σκαλιών λειτουργίας (D29) ζει στο API· εδώ το `disabled`
 * υπάρχει για να **εξηγήσει**, όχι για να προστατεύσει. Γι' αυτό και τίποτα
 * δεν κρύβεται: ένα κρυμμένο κουμπί μοιάζει με λειτουργία που δεν υπάρχει,
 * ενώ ένα ανενεργό με εξήγηση λέει τι φταίει και τι θα το άλλαζε.
 *
 * ── Άγνωστο σκαλί δεν κλειδώνει τίποτα ───────────────────────────────
 * Όταν οι ρυθμίσεις δεν φόρτωσαν (`null`), τα κουμπιά μένουν ενεργά: «δεν
 * ξέρω» δεν είναι «όχι» (D19), και η αλήθεια είναι ούτως ή άλλως το `422` του
 * API — το UI απλώς την προλαβαίνει οπτικά όταν την ξέρει.
 *
 * ── Καμία ενέργεια με ένα κλικ ───────────────────────────────────────
 * Το dismiss και το rerun περνούν από επιβεβαίωση επιτόπου· το approve ανοίγει
 * τον διάλογο, που είναι η δική του επιβεβαίωση.
 */
const props = withDefaults(
  defineProps<{
    status: ProcessedMessageStatus;
    /** Το σκαλί λειτουργίας **τώρα** — `null` όταν είναι άγνωστο. */
    shadowMode: boolean | null;
    deskWritesEnabled: boolean | null;
    busy?: boolean;
    pending?: OperatorActionType | null;
  }>(),
  { busy: false, pending: null },
);

const emit = defineEmits<{
  approve: [];
  dismiss: [];
  rerun: [];
}>();

/** Ποια ενέργεια περιμένει επιβεβαίωση αυτή τη στιγμή. */
const confirming = ref<'DISMISS' | 'RERUN' | null>(null);

const isReviewable = computed(() => props.status === 'NEEDS_REVIEW');

const inShadowMode = computed(() => props.shadowMode === true);
const deskWritesClosed = computed(() => props.deskWritesEnabled === false);

const approveDisabled = computed(
  () => props.busy || inShadowMode.value || deskWritesClosed.value,
);
const dismissDisabled = computed(() => props.busy || inShadowMode.value);
const rerunDisabled = computed(() => props.busy);

const SHADOW_REASON =
  'Το shadow mode είναι ενεργό: τίποτα δεν φεύγει προς το Zoho, ούτε με ρητή ' +
  'εντολή χειριστή. Απενεργοποίησε το shadow mode στις ρυθμίσεις για να ' +
  'ξεκλειδώσουν η δημιουργία ticket και η απόρριψη.';

const DESK_REASON =
  'Οι εγγραφές προς το Zoho Desk είναι κλειστές: κανένα ticket δεν ' +
  'δημιουργείται, ούτε με ρητή εντολή χειριστή. Άνοιξέ τις στις ρυθμίσεις για ' +
  'να ξεκλειδώσει η δημιουργία ticket.';

const PENDING_LABEL: Record<OperatorActionType, string> = {
  APPROVE: 'Δημιουργία ticket',
  DISMISS: 'Απόρριψη',
  RERUN: 'Ξανατρέξιμο',
};

const pendingLabel = computed(() =>
  props.pending === null || props.pending === undefined
    ? null
    : (PENDING_LABEL[props.pending] ?? String(props.pending)),
);

/** Η ερώτηση λέει τι θα γίνει — «είσαι σίγουρος;» δεν είναι πληροφορία. */
const CONFIRM_QUESTION: Record<'DISMISS' | 'RERUN', string> = {
  DISMISS:
    'Να κλείσει το μήνυμα ως απορριφθέν και να τακτοποιηθεί στο Zoho Mail;',
  RERUN:
    'Να ξαναμπεί το μήνυμα στην ουρά, με φρέσκια κρίση του μοντέλου και τις ' +
    'τρέχουσες ρυθμίσεις;',
};

const confirmQuestion = computed(() =>
  confirming.value === null ? '' : CONFIRM_QUESTION[confirming.value],
);

const approveTitle = computed(() =>
  inShadowMode.value
    ? SHADOW_REASON
    : deskWritesClosed.value
      ? DESK_REASON
      : 'Δημιούργησε το ticket με τα πεδία της κρίσης του μοντέλου.',
);

function ask(action: 'DISMISS' | 'RERUN'): void {
  confirming.value = action;
}

function cancel(): void {
  confirming.value = null;
}

function confirm(): void {
  const action = confirming.value;
  confirming.value = null;

  if (action === 'DISMISS') {
    emit('dismiss');
  } else if (action === 'RERUN') {
    emit('rerun');
  }
}
</script>

<template>
  <UCard v-if="isReviewable">
    <template #header>
      <h2 class="text-lg font-semibold">Ενέργειες</h2>
    </template>

    <div class="space-y-3">
      <div class="flex flex-wrap gap-2">
        <UButton
          color="primary"
          :disabled="approveDisabled"
          icon="i-lucide-ticket"
          label="Δημιουργία ticket"
          :title="approveTitle"
          data-testid="action-approve"
          @click="emit('approve')"
        />
        <UButton
          color="neutral"
          :disabled="dismissDisabled"
          icon="i-lucide-circle-slash"
          label="Απόρριψη"
          :title="
            inShadowMode
              ? SHADOW_REASON
              : 'Κλείσε το μήνυμα ως απορριφθέν και τακτοποίησέ το.'
          "
          variant="outline"
          data-testid="action-dismiss"
          @click="ask('DISMISS')"
        />
        <UButton
          color="neutral"
          :disabled="rerunDisabled"
          icon="i-lucide-refresh-cw"
          label="Ξανατρέξιμο"
          title="Ξαναπέρασε το μήνυμα από την pipeline, με φρέσκια κρίση."
          variant="outline"
          data-testid="action-rerun"
          @click="ask('RERUN')"
        />
      </div>

      <p v-if="busy" class="text-sm text-muted" data-testid="action-pending">
        Εκκρεμεί: {{ pendingLabel ?? 'ενέργεια χειριστή' }} — περίμενε την
        απάντηση του api.
      </p>

      <div
        v-if="confirming !== null"
        class="rounded-lg border border-default p-3 space-y-2"
        data-testid="action-confirm"
      >
        <p class="text-sm">{{ confirmQuestion }}</p>
        <div class="flex flex-wrap gap-2">
          <UButton
            color="primary"
            label="Ναι, εκτέλεσέ το"
            size="sm"
            data-testid="confirm-yes"
            @click="confirm()"
          />
          <UButton
            color="neutral"
            label="Άκυρο"
            size="sm"
            variant="ghost"
            data-testid="confirm-cancel"
            @click="cancel()"
          />
        </div>
      </div>

      <!--
        D33 — ανενεργό **με εξήγηση**: ο guard ζει στο API, το κείμενο εδώ λέει
        τι φταίει και τι θα το άλλαζε.
      -->
      <UAlert
        v-if="inShadowMode"
        color="info"
        icon="i-lucide-eye-off"
        title="Shadow mode — καμία ενέργεια προς το Zoho"
        :description="SHADOW_REASON"
        variant="subtle"
        data-testid="reason-shadow"
      />

      <UAlert
        v-else-if="deskWritesClosed"
        color="warning"
        icon="i-lucide-ticket-x"
        title="Οι εγγραφές προς το Zoho Desk είναι κλειστές"
        :description="DESK_REASON"
        variant="subtle"
        data-testid="reason-desk"
      />
    </div>
  </UCard>
</template>
