<script setup lang="ts">
import type { ProcessedMessageDetail } from '@auto-tickets/shared';
import { computed } from 'vue';

import { formatPercent } from '~/utils/format';
import {
  decisionPathLabel,
  decisionReasonLabel,
  deskTicketMissingReason,
  explainDecision,
} from '~/utils/triage-display';
import CopyValue from './CopyValue.vue';

/**
 * Η απόφαση του pipeline για ένα μήνυμα — η καρδιά της λεπτομέρειας.
 *
 * Σειρά ανάγνωσης, όχι σειρά δεδομένων: **πρώτα η έκβαση, μετά ο λόγος**, και
 * μόνο μετά η ταξινόμηση. Ο χειριστής που ανοίγει ένα `NEEDS_REVIEW` θέλει να
 * μάθει γιατί κόλλησε, όχι ποια κατηγορία μάντεψε το μοντέλο.
 */
const props = withDefaults(
  defineProps<{
    message: ProcessedMessageDetail;
    thresholds?: Record<string, number>;
    departmentLabel?: (key: string) => string;
  }>(),
  { thresholds: () => ({}), departmentLabel: (key: string) => key },
);

const explanation = computed(() =>
  explainDecision(props.message, props.thresholds),
);

/** D29 — γιατί λείπει το `deskTicketId`, όταν λείπει για λόγο που αξίζει να ειπωθεί. */
const missingTicketReason = computed(() =>
  deskTicketMissingReason(
    props.message.status,
    props.message.deskTicketId,
    props.message.shadowMode,
    props.message.deskWritesEnabled,
  ),
);

const TONE_COLOR = {
  success: 'success',
  neutral: 'neutral',
  warning: 'warning',
  error: 'error',
} as const;
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-lg font-semibold">{{ explanation.headline }}</h2>
          <p class="text-sm text-muted">
            {{ decisionPathLabel(message.decisionPath) }}
          </p>
        </div>
        <UBadge
          v-if="message.deskTicketId"
          color="success"
          icon="i-lucide-ticket"
          variant="subtle"
          :label="`Desk #${message.deskTicketId}`"
        />
        <UBadge
          v-else-if="missingTicketReason"
          color="warning"
          icon="i-lucide-ticket-x"
          variant="subtle"
          label="χωρίς ticket"
        />
      </div>
    </template>

    <!-- Ο λόγος πρώτος: αυτό ήρθε να διαβάσει ο χειριστής. -->
    <UAlert
      v-if="explanation.reason"
      :color="TONE_COLOR[explanation.tone]"
      :description="explanation.reason"
      icon="i-lucide-help-circle"
      title="Γιατί κατέληξε εδώ"
      variant="subtle"
      class="mb-4"
    />

    <!--
      D37 — ο καταγεγραμμένος λόγος, δίπλα στο «ποιος έκρινε» της κεφαλίδας.
      Έξω από το `v-if` της ταξινόμησης επίτηδες: τα rule skips δεν έχουν
      καθόλου ταξινόμηση, κι είναι ακριβώς αυτά που ρωτά ο χειριστής.
    -->
    <dl class="mb-4 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
      <div
        data-testid="decision-reason"
        :title="
          message.decisionReason === null
            ? 'Χωρίς καταγεγραμμένο λόγο: έκβαση που δεν έχει λόγο (ticket) ή μήνυμα πριν την καταγραφή λόγου (D37).'
            : undefined
        "
      >
        <dt class="text-xs text-muted">Λόγος</dt>
        <dd class="font-medium">
          {{ decisionReasonLabel(message.decisionReason) }}
          <code v-if="message.decisionReason" class="text-xs text-muted">
            {{ message.decisionReason }}
          </code>
        </dd>
      </div>
      <!-- Καμία παύλα εδώ: «δεν υπάρχει ένδειξη» δεν είναι πληροφορία. -->
      <div v-if="message.decisionDetail" data-testid="decision-detail">
        <dt class="text-xs text-muted">Ένδειξη</dt>
        <dd class="font-medium break-all">
          <code class="text-xs">{{ message.decisionDetail }}</code>
        </dd>
      </div>
    </dl>

    <div v-if="explanation.classification" class="space-y-4">
      <p
        v-if="explanation.classificationSource === 'audit'"
        class="text-xs text-muted"
      >
        Η ταξινόμηση παρακάτω έρχεται από τη νεότερη εγγραφή audit: το api
        αποθηκεύει το <code>decision</code> μόνο όταν δημιουργείται ticket.
      </p>

      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <div>
          <dt class="text-xs text-muted">Κατηγορία</dt>
          <dd class="font-medium">{{ explanation.classification.category }}</dd>
        </div>
        <div>
          <dt class="text-xs text-muted">Προτεραιότητα</dt>
          <dd class="font-medium">{{ explanation.classification.priority }}</dd>
        </div>
        <div>
          <dt class="text-xs text-muted">Αίτημα υποστήριξης</dt>
          <dd class="font-medium">
            {{ explanation.classification.isSupportRequest ? 'Ναι' : 'Όχι' }}
          </dd>
        </div>
        <div v-if="explanation.classification.department">
          <dt class="text-xs text-muted">Τμήμα</dt>
          <dd class="font-medium">
            {{ departmentLabel(explanation.classification.department) }}
            <code class="text-xs text-muted">
              {{ explanation.classification.department }}
            </code>
          </dd>
        </div>
      </dl>

      <div v-for="reading in explanation.confidences" :key="reading.label">
        <div class="flex items-baseline justify-between text-sm">
          <span class="text-muted">{{ reading.label }}</span>
          <span
            :class="
              reading.meetsThreshold === false
                ? 'font-semibold text-warning'
                : 'font-semibold'
            "
          >
            {{ formatPercent(reading.value) }}
            <template v-if="reading.threshold !== null">
              <span class="text-muted font-normal">
                / κατώφλι {{ formatPercent(reading.threshold) }}
              </span>
            </template>
          </span>
        </div>
      </div>

      <div v-if="explanation.classification.summary">
        <h3 class="text-xs text-muted">Σύνοψη</h3>
        <p>{{ explanation.classification.summary }}</p>
      </div>

      <div v-if="explanation.classification.reasoning">
        <h3 class="text-xs text-muted">Αιτιολόγηση του μοντέλου</h3>
        <p class="text-sm">{{ explanation.classification.reasoning }}</p>
      </div>

      <UAlert
        v-if="explanation.classification.containsCredentials"
        color="warning"
        description="Το μοντέλο εντόπισε διαπιστευτήρια στο μήνυμα."
        icon="i-lucide-key-round"
        title="Προσοχή"
        variant="subtle"
      />
    </div>

    <template v-if="message.deskTicketId" #footer>
      <div
        class="flex flex-wrap items-center gap-2"
        data-testid="copy-desk-ticket"
      >
        <span class="text-sm text-muted">Ticket στο Desk:</span>
        <CopyValue :value="message.deskTicketId" label="ticket" />
      </div>
    </template>
    <template v-else-if="missingTicketReason" #footer>
      <p class="text-sm text-muted" data-testid="desk-ticket-missing-reason">
        {{ missingTicketReason }}
      </p>
    </template>
  </UCard>
</template>
