<script setup lang="ts">
import type { ProcessedMessageListItem } from '@auto-tickets/shared';
import type { TableColumn } from '@nuxt/ui';
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import MessageFilters from '~/components/triage/MessageFilters.vue';
import StatusBadge from '~/components/triage/StatusBadge.vue';
import { useTriageStore } from '~/stores/triage';
import { formatDateTime } from '~/utils/format';
import {
  decisionPathLabel,
  decisionReasonLabel,
  showsDeskWritesDisabledBadge,
} from '~/utils/triage-display';
import type { TriageFilters } from '~/utils/triage-query';

useHead({ title: 'Triage' });

const store = useTriageStore();
const route = useRoute();
const router = useRouter();

/**
 * **URL → store.** Το πρώτο φόρτωμα και το back/forward του browser περνούν
 * από εδώ· το store αγνοεί ό,τι δείχνει ήδη, οπότε ο κύκλος δεν
 * αυτοτροφοδοτείται.
 */
watch(() => route.query, (query) => store.applyRouteQuery(query), {
  immediate: true,
  deep: true,
});

/**
 * **store → URL.** Ο έλεγχος ισότητας δεν είναι καλλωπισμός: χωρίς αυτόν κάθε
 * φόρτωμα θα έγραφε ξανά το ίδιο URL και θα γέμιζε το ιστορικό με εγγραφές
 * που δεν διαφέρουν σε τίποτα.
 */
watch(
  () => store.routeQuery,
  (query) => {
    if (!sameQuery(query, route.query)) {
      void router.replace({ query });
    }
  },
  { deep: true },
);

function sameQuery(
  a: Record<string, string>,
  b: Record<string, unknown>,
): boolean {
  const left = new URLSearchParams(a);
  left.sort();

  const right = new URLSearchParams(
    Object.entries(b)
      .filter(([, value]) => typeof value === 'string')
      .map(([key, value]) => [key, value as string]),
  );
  right.sort();

  return left.toString() === right.toString();
}

const columns: TableColumn<ProcessedMessageListItem>[] = [
  { accessorKey: 'receivedTime', header: 'Ελήφθη' },
  { accessorKey: 'fromAddress', header: 'Από' },
  { accessorKey: 'subject', header: 'Θέμα' },
  { accessorKey: 'status', header: 'Έκβαση' },
  { accessorKey: 'decisionPath', header: 'Ποιος έκρινε' },
  { id: 'reason', header: 'Λόγος' },
  { id: 'category', header: 'Κατηγορία' },
  { id: 'department', header: 'Τμήμα' },
  { id: 'ticket', header: 'Ticket' },
];

/** Το `UTable` θέλει mutable array· το store κρατά τη λίστα readonly. */
const rows = computed(() => [...store.items]);

const rangeLabel = computed(() => {
  if (store.total === 0) {
    return '0';
  }

  const first = (store.filters.page - 1) * store.filters.pageSize + 1;
  const last = Math.min(first + store.items.length - 1, store.total);

  return `${first}–${last} από ${store.total}`;
});

function onFilters(patch: Partial<TriageFilters>): void {
  store.setFilter(patch);
}
</script>

<template>
  <UPageHeader
    title="Triage"
    description="Κάθε μήνυμα που πέρασε από το pipeline, με την έκβασή του."
  />

  <div class="mt-6 space-y-4">
    <MessageFilters
      :filters="store.filters"
      :search="store.searchInput"
      @update:filters="onFilters"
      @update:search="store.setSearch"
      @reset="store.resetFilters"
    />

    <UAlert
      v-if="store.listStatus === 'error'"
      color="error"
      icon="i-lucide-plug-zap"
      title="Η λίστα δεν φορτώθηκε"
      :description="store.listError ?? ''"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="store.fetchList()"
        />
      </template>
    </UAlert>

    <UTable
      :columns="columns"
      :data="rows"
      :loading="store.listStatus === 'loading'"
      class="w-full"
    >
      <template #receivedTime-cell="{ row }">
        <span class="whitespace-nowrap">
          {{ formatDateTime(row.original.receivedTime) }}
        </span>
      </template>

      <template #fromAddress-cell="{ row }">
        <span class="text-sm">{{ row.original.fromAddress }}</span>
      </template>

      <template #subject-cell="{ row }">
        <NuxtLink
          :to="`/triage/${encodeURIComponent(row.original.zohoMessageId)}`"
          class="font-medium hover:underline"
        >
          {{ row.original.subject || '(χωρίς θέμα)' }}
        </NuxtLink>
      </template>

      <template #status-cell="{ row }">
        <div class="flex items-center gap-1">
          <StatusBadge :status="row.original.status" />
          <UBadge
            v-if="row.original.shadowMode"
            color="info"
            label="shadow"
            size="sm"
            title="Έτρεξε σε shadow mode — καμία ενέργεια στο Zoho"
            variant="subtle"
          />
          <UBadge
            v-if="
              showsDeskWritesDisabledBadge(
                row.original.status,
                row.original.shadowMode,
                row.original.deskWritesEnabled,
              )
            "
            color="warning"
            label="χωρίς ticket"
            size="sm"
            title="Οι εγγραφές προς το Zoho Desk ήταν κλειστές — δεν δημιουργήθηκε ticket"
            variant="subtle"
          />
        </div>
      </template>

      <template #decisionPath-cell="{ row }">
        <span
          class="text-sm text-muted"
          :title="decisionPathLabel(row.original.decisionPath)"
        >
          {{ row.original.decisionPath ?? '—' }}
        </span>
      </template>

      <!--
        D37 — ο κωδικός ωμός (πάνω του πατά το φίλτρο και ο κανόνας που θα
        αλλάξει ο χειριστής), η ελληνική ετικέτα ως tooltip. Η ένδειξη κόβεται
        αντί να σπρώξει τη στήλη — ολόκληρη ζει στη λεπτομέρεια.
      -->
      <template #reason-cell="{ row }">
        <span
          class="flex max-w-56 items-center gap-1 text-sm"
          data-testid="reason-cell"
          :title="decisionReasonLabel(row.original.decisionReason)"
        >
          <template v-if="row.original.decisionReason">
            <UBadge
              color="neutral"
              :label="row.original.decisionReason"
              size="sm"
              variant="subtle"
            />
            <span
              v-if="row.original.decisionDetail"
              class="truncate text-muted"
            >
              · {{ row.original.decisionDetail }}
            </span>
          </template>
          <span v-else class="text-muted">—</span>
        </span>
      </template>

      <template #category-cell="{ row }">
        <span class="text-sm">{{ row.original.decision?.category ?? '—' }}</span>
      </template>

      <template #department-cell="{ row }">
        <span class="text-sm">
          {{ row.original.decision?.department ?? '—' }}
        </span>
      </template>

      <template #ticket-cell="{ row }">
        <UBadge
          v-if="row.original.deskTicketId"
          color="success"
          :label="`#${row.original.deskTicketId}`"
          size="sm"
          variant="subtle"
        />
        <span v-else class="text-muted">—</span>
      </template>

      <!--
        Δύο διαφορετικά «κενά», δύο διαφορετικές ενέργειες: αν φταίνε τα
        φίλτρα, ο χειριστής τα χαλαρώνει· αν δεν υπάρχουν καθόλου δεδομένα,
        πάει να δει γιατί δεν τρέχει το pipeline.
      -->
      <template #empty>
        <div v-if="store.listStatus === 'error'" class="py-6 text-center">
          <p class="text-muted">Δεν υπάρχει λίστα να δείξουμε.</p>
        </div>
        <div v-else-if="store.isFiltered" class="py-6 text-center">
          <p class="font-medium">Κανένα μήνυμα δεν ταιριάζει στα φίλτρα.</p>
          <p class="text-sm text-muted">
            Τα δεδομένα υπάρχουν — το φίλτρο είναι που δεν έπιασε τίποτα.
          </p>
          <UButton
            class="mt-3"
            color="neutral"
            label="Καθάρισε τα φίλτρα"
            variant="outline"
            @click="store.resetFilters()"
          />
        </div>
        <div v-else class="py-6 text-center">
          <p class="font-medium">Δεν υπάρχει κανένα επεξεργασμένο μήνυμα.</p>
          <p class="text-sm text-muted">
            Κανένα μήνυμα δεν έχει περάσει ακόμη από το pipeline.
          </p>
        </div>
      </template>
    </UTable>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <span class="text-sm text-muted">{{ rangeLabel }}</span>

      <UPagination
        :items-per-page="store.filters.pageSize"
        :page="store.filters.page"
        :total="store.total"
        @update:page="store.setPage"
      />
    </div>
  </div>
</template>
