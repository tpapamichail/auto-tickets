<script setup lang="ts">
import type { ClassificationAuditView } from '@auto-tickets/shared';

import { formatDateTime, formatJson, formatLatency } from '~/utils/format';

/**
 * Το append-only ιστορικό των κλήσεων στο μοντέλο, **νεότερη πρώτη** — έτσι
 * το επιστρέφει το api και έτσι διαβάζεται: η τελευταία προσπάθεια εξηγεί την
 * τρέχουσα κατάσταση, οι προηγούμενες εξηγούν γιατί χρειάστηκε άλλη.
 *
 * Τα μεγάλα κείμενα (structured output, ωμή απάντηση, τι είδε το μοντέλο)
 * μπαίνουν σε native `<details>`: αναδιπλώνονται χωρίς JavaScript και το
 * περιεχόμενό τους παραμένει στη σελίδα για αναζήτηση με Ctrl+F.
 */
defineProps<{ audits: readonly ClassificationAuditView[] }>();
</script>

<template>
  <UCard>
    <template #header>
      <h2 class="text-lg font-semibold">Κλήσεις στο μοντέλο</h2>
    </template>

    <p v-if="audits.length === 0" class="text-sm text-muted">
      Καμία κλήση στο μοντέλο — η απόφαση δεν πέρασε από LLM (κανόνας,
      αντιστοίχιση νήματος ή σφάλμα πριν την ταξινόμηση).
    </p>

    <ol v-else class="space-y-4">
      <li
        v-for="(audit, index) in audits"
        :key="`${audit.createdAt}-${index}`"
        class="border-l-2 border-accented pl-4"
        data-testid="audit-entry"
      >
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span class="font-medium">{{ formatDateTime(audit.createdAt) }}</span>
          <UBadge
            v-if="index === 0 && audits.length > 1"
            color="info"
            label="νεότερη"
            size="sm"
            variant="subtle"
          />
          <code class="text-xs">{{ audit.model }}</code>
        </div>

        <dl class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <div>
            <dt class="inline">prompt</dt>
            <dd class="inline font-medium">{{ audit.promptVersion }}</dd>
          </div>
          <div>
            <dt class="inline">ρυθμίσεις v</dt>
            <dd class="inline font-medium">{{ audit.settingsVersion }}</dd>
          </div>
          <div>
            <dt class="inline">tokens</dt>
            <dd class="inline font-medium">
              {{ audit.inputTokens }} in / {{ audit.outputTokens }} out
            </dd>
          </div>
          <div>
            <dt class="inline">χρόνος</dt>
            <dd class="inline font-medium">
              {{ formatLatency(audit.latencyMs) }}
            </dd>
          </div>
        </dl>

        <details v-if="audit.parsedResult" class="mt-2">
          <summary class="cursor-pointer text-sm">Structured output</summary>
          <pre
            class="mt-1 overflow-x-auto rounded bg-elevated p-2 text-xs"
          >{{ formatJson(audit.parsedResult) }}</pre>
        </details>

        <details class="mt-2">
          <summary class="cursor-pointer text-sm">
            Ωμή απάντηση του μοντέλου
          </summary>
          <pre
            class="mt-1 overflow-x-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap"
          >{{ audit.rawResponse }}</pre>
        </details>

        <details v-if="audit.sentPrompt" class="mt-2">
          <summary class="cursor-pointer text-sm">
            Τι στάλθηκε στο μοντέλο (αυτούσιο)
          </summary>
          <pre
            class="mt-1 overflow-x-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap"
          >{{ audit.sentPrompt }}</pre>
        </details>
        <details v-else class="mt-2">
          <summary class="cursor-pointer text-sm">
            Τι είδε το μοντέλο (καθαρισμένο)
          </summary>
          <pre
            class="mt-1 overflow-x-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap"
          >{{ audit.redactedInput }}</pre>
        </details>
      </li>
    </ol>
  </UCard>
</template>
