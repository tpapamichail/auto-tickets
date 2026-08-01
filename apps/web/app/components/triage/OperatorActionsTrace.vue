<script setup lang="ts">
import type {
  OperatorAction,
  OperatorActionOutcome,
  OperatorActionType,
} from '@auto-tickets/shared';

import { formatDateTime } from '~/utils/format';
import type { BadgeColor } from '~/utils/triage-display';

/**
 * Το ίχνος των ενεργειών χειριστή (D33) — **παλαιότερη γραμμή πρώτη**, όπως το
 * γράφει το api (append-only) και όπως διαβάζεται μια ιστορία: τι δοκίμασε ο
 * χειριστής, με τι σειρά και τι βγήκε.
 *
 * Αντίστροφη σειρά από το `AuditTimeline` δίπλα του, και σκόπιμα: εκεί η
 * νεότερη κλήση εξηγεί την τρέχουσα κατάσταση· εδώ οι γραμμές είναι πράξεις
 * ανθρώπου, και μια πράξη διαβάζεται με τη σειρά που έγινε.
 *
 * Το `error` είναι **κωδικός**, όχι κείμενο σφάλματος (D33), και δείχνεται
 * αυτούσιος: ο χειριστής που θα ρωτήσει «γιατί» χρειάζεται τον κωδικό, όχι μια
 * παράφρασή του.
 */
defineProps<{ actions: readonly OperatorAction[] }>();

const ACTION_LABEL: Record<OperatorActionType, string> = {
  APPROVE: 'Δημιουργία ticket',
  DISMISS: 'Απόρριψη',
  RERUN: 'Ξανατρέξιμο',
};

const OUTCOME_LABEL: Record<OperatorActionOutcome, string> = {
  PENDING: 'Εκκρεμεί',
  OK: 'Ολοκληρώθηκε',
  PARTIAL: 'Εν μέρει',
  FAILED: 'Απέτυχε',
};

const OUTCOME_COLOR: Record<OperatorActionOutcome, BadgeColor> = {
  PENDING: 'neutral',
  OK: 'success',
  PARTIAL: 'warning',
  FAILED: 'error',
};

/** Άγνωστη τιμή σημαίνει ότι το api προχώρησε: τη δείχνουμε ωμή, δεν την κρύβουμε. */
function actionLabel(action: OperatorActionType): string {
  return ACTION_LABEL[action] ?? String(action);
}

function outcomeLabel(outcome: OperatorActionOutcome): string {
  return OUTCOME_LABEL[outcome] ?? String(outcome);
}

function outcomeColor(outcome: OperatorActionOutcome): BadgeColor {
  return OUTCOME_COLOR[outcome] ?? 'neutral';
}

/**
 * Τα `params` ως γραμμές. Είναι **keys ρυθμίσεων** και κατηγορία (D33 — ποτέ
 * Zoho id, ποτέ σώμα email), οπότε δείχνονται όπως γράφτηκαν: αυτό ακριβώς
 * ταξίδεψε.
 */
function paramRows(
  params: Record<string, unknown> | undefined,
): { key: string; value: string }[] {
  if (params === undefined || params === null) {
    return [];
  }

  return Object.entries(params).map(([key, value]) => ({
    key,
    value: typeof value === 'string' ? value : JSON.stringify(value),
  }));
}
</script>

<template>
  <UCard>
    <template #header>
      <h2 class="text-lg font-semibold">Ενέργειες χειριστή</h2>
    </template>

    <p v-if="actions.length === 0" class="text-sm text-muted">
      Καμία ενέργεια χειριστή σε αυτό το μήνυμα — ό,τι βλέπεις το αποφάσισε η
      pipeline μόνη της.
    </p>

    <ol v-else class="space-y-4">
      <li
        v-for="(entry, index) in actions"
        :key="`${entry.at}-${index}`"
        class="border-l-2 border-accented pl-4"
        data-testid="operator-action"
      >
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span class="font-medium">{{ actionLabel(entry.action) }}</span>
          <UBadge
            :color="outcomeColor(entry.outcome)"
            :label="outcomeLabel(entry.outcome)"
            size="sm"
            variant="subtle"
          />
          <span class="text-muted">{{ formatDateTime(entry.at) }}</span>
        </div>

        <p v-if="entry.error" class="mt-1 text-sm text-error">
          Κωδικός: <code class="text-xs">{{ entry.error }}</code>
        </p>

        <dl
          v-if="paramRows(entry.params).length > 0"
          class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted"
        >
          <div v-for="row in paramRows(entry.params)" :key="row.key">
            <dt class="inline">{{ row.key }}</dt>
            <dd class="inline font-medium">{{ row.value }}</dd>
          </div>
        </dl>
      </li>
    </ol>
  </UCard>
</template>
