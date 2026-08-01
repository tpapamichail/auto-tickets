<script setup lang="ts">
import type { ApproveActionRequest } from '@auto-tickets/shared';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import ApproveDialog from '~/components/triage/ApproveDialog.vue';
import AuditTimeline from '~/components/triage/AuditTimeline.vue';
import CopyValue from '~/components/triage/CopyValue.vue';
import DecisionCard from '~/components/triage/DecisionCard.vue';
import OperatorActions from '~/components/triage/OperatorActions.vue';
import OperatorActionsTrace from '~/components/triage/OperatorActionsTrace.vue';
import StatusBadge from '~/components/triage/StatusBadge.vue';
import { useTriageStore } from '~/stores/triage';
import { formatDateTime } from '~/utils/format';
import {
  destinationFolder,
  explainDecision,
  showsDeskWritesDisabledBadge,
} from '~/utils/triage-display';

const route = useRoute();
const store = useTriageStore();

const messageId = computed(() => String(route.params.id ?? ''));

useHead({ title: 'Triage — μήνυμα' });

watch(
  messageId,
  (id) => {
    void store.loadDetail(id);
    // Οι ετικέτες τμημάτων και τα κατώφλια είναι στολίδι: φορτώνονται δίπλα,
    // δεν μπλοκάρουν τίποτα, και η αποτυχία τους δεν φαίνεται στη σελίδα.
    void store.loadSettings();
  },
  { immediate: true },
);

const message = computed(() => store.detail);
const folder = computed(() =>
  message.value === null ? null : destinationFolder(message.value.status),
);

// ── Ενέργειες χειριστή (D33) ────────────────────────────────────

const approveOpen = ref(false);

/**
 * Η ίδια κρίση που βλέπει η κάρτα απόφασης — και η ίδια που θα διάβαζε το api
 * αν το σώμα του approve ερχόταν κενό: το `decision` όταν υπάρχει, αλλιώς η
 * νεότερη εγγραφή audit με `parsedResult`.
 */
const judgment = computed(() =>
  message.value === null
    ? null
    : explainDecision(message.value, store.thresholds).classification,
);

const notice = computed(() => store.actionNotice);

const NOTICE_COLOR = {
  success: 'success',
  warning: 'warning',
  error: 'error',
} as const;

const NOTICE_ICON = {
  success: 'i-lucide-circle-check',
  warning: 'i-lucide-triangle-alert',
  error: 'i-lucide-octagon-alert',
} as const;

/** Το σφάλμα του approve ζει μέσα στον διάλογο όσο αυτός είναι ανοιχτός. */
const approveError = computed(() =>
  approveOpen.value && notice.value?.tone === 'error'
    ? notice.value.message
    : null,
);

function openApprove(): void {
  store.clearActionNotice();
  approveOpen.value = true;
}

/**
 * Ο διάλογος κλείνει όταν η ενέργεια πέτυχε — ή όταν δεν έχει πια νόημα να
 * μείνει ανοιχτός: ένα `409` σημαίνει ότι το μήνυμα δεν είναι πια
 * `NEEDS_REVIEW`, και καμία διόρθωση στη φόρμα δεν το αλλάζει αυτό.
 */
async function submitApprove(request: ApproveActionRequest): Promise<void> {
  const ok = await store.approve(request);

  if (ok || store.detail?.status !== 'NEEDS_REVIEW') {
    approveOpen.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <UButton
      color="neutral"
      icon="i-lucide-arrow-left"
      label="Πίσω στη λίστα"
      to="/triage"
      variant="ghost"
    />

    <div v-if="store.detailStatus === 'loading'" class="space-y-3">
      <USkeleton class="h-8 w-2/3" />
      <USkeleton class="h-40 w-full" />
    </div>

    <UAlert
      v-else-if="store.detailStatus === 'not-found'"
      color="warning"
      icon="i-lucide-file-question"
      title="Δεν βρέθηκε αυτό το μήνυμα"
      :description="`Κανένα μήνυμα με zohoMessageId «${messageId}». Ίσως δεν το έχει δει ακόμη το pipeline.`"
      variant="subtle"
    />

    <UAlert
      v-else-if="store.detailStatus === 'error'"
      color="error"
      icon="i-lucide-plug-zap"
      title="Το μήνυμα δεν φορτώθηκε"
      :description="store.detailError ?? ''"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="store.retryDetail()"
        />
      </template>
    </UAlert>

    <template v-else-if="message">
      <header class="space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <StatusBadge :status="message.status" size="md" />
          <UBadge
            v-if="message.shadowMode"
            color="info"
            icon="i-lucide-eye-off"
            label="shadow mode — καμία ενέργεια στο Zoho"
            variant="subtle"
          />
          <UBadge
            v-if="
              showsDeskWritesDisabledBadge(
                message.status,
                message.shadowMode,
                message.deskWritesEnabled,
              )
            "
            color="warning"
            icon="i-lucide-ticket-x"
            label="εγγραφές Desk κλειστές — δεν δημιουργήθηκε ticket"
            variant="subtle"
          />
        </div>

        <h1 class="text-2xl font-semibold">
          {{ message.subject || '(χωρίς θέμα)' }}
        </h1>

        <p class="text-sm text-muted">
          {{ message.fromAddress }} ·
          {{ formatDateTime(message.receivedTime) }}
        </p>
      </header>

      <UAlert
        v-if="message.lastError"
        color="error"
        icon="i-lucide-octagon-alert"
        title="Τελευταίο σφάλμα"
        :description="message.lastError"
        variant="subtle"
      />

      <UAlert
        v-if="notice && !approveOpen"
        :color="NOTICE_COLOR[notice.tone]"
        :icon="NOTICE_ICON[notice.tone]"
        :description="notice.message"
        :title="
          notice.tone === 'success' ? 'Η ενέργεια ολοκληρώθηκε' : 'Προσοχή'
        "
        variant="subtle"
        data-testid="action-notice"
      />

      <DecisionCard
        :department-label="store.departmentLabel"
        :message="message"
        :thresholds="store.thresholds"
      />

      <OperatorActions
        :busy="store.actionStatus === 'running'"
        :desk-writes-enabled="store.deskWritesEnabled"
        :pending="store.pendingAction"
        :shadow-mode="store.shadowMode"
        :status="message.status"
        @approve="openApprove()"
        @dismiss="store.dismiss()"
        @rerun="store.rerun()"
      />

      <ApproveDialog
        v-model:open="approveOpen"
        :busy="store.actionStatus === 'running'"
        :classification="judgment"
        :departments="store.departments"
        :error="approveError"
        :missing="store.actionMissing"
        :priorities="store.priorities"
        :subject="message.subject"
        @submit="submitApprove"
      />

      <UCard>
        <template #header>
          <h2 class="text-lg font-semibold">Πού είναι το email</h2>
        </template>

        <!--
          D23: το σώμα του email δεν υπάρχει στη Mongo και δεν φέρνεται από
          πουθενά. Ό,τι δίνει αυτή η κάρτα είναι οδηγίες για να το βρει ο
          χειριστής μόνος του στο Zoho Mail.
        -->
        <dl class="space-y-3">
          <div>
            <dt class="text-xs text-muted">zohoMessageId</dt>
            <dd><CopyValue :value="message.zohoMessageId" label="message id" /></dd>
          </div>

          <div v-if="message.zohoThreadId">
            <dt class="text-xs text-muted">νήμα</dt>
            <dd><CopyValue :value="message.zohoThreadId" label="thread id" /></dd>
          </div>

          <div>
            <dt class="text-xs text-muted">φάκελος-προορισμός (D16)</dt>
            <dd v-if="folder"><CopyValue :value="folder" label="φάκελο" /></dd>
            <dd v-else class="text-sm text-muted">
              Δεν έχει μετακινηθεί — δεν υπάρχει τελική έκβαση ακόμη.
            </dd>
          </div>

          <div>
            <dt class="text-xs text-muted">φάκελος προέλευσης (id)</dt>
            <dd><CopyValue :value="message.folderId" label="folder id" /></dd>
          </div>

          <div>
            <dt class="text-xs text-muted">προσπάθειες</dt>
            <dd class="font-medium">{{ message.attempts }}</dd>
          </div>
        </dl>
      </UCard>

      <AuditTimeline :audits="message.audits" />

      <OperatorActionsTrace :actions="message.operatorActions" />
    </template>
  </div>
</template>
