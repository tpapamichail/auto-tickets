<script setup lang="ts">
import type { SettingsFormField, SettingsHistoryEntry } from '@auto-sales/shared';
import { computed, onMounted, ref } from 'vue';

import HistoryDiff from '~/components/settings/HistoryDiff.vue';
import { useHistoryStore } from '~/stores/history';
import { useSettingsStore } from '~/stores/settings';
import { formatDateTime } from '~/utils/format';

/**
 * «Ποιος άλλαξε τι και πότε» (T45) — το `GET /admin/settings/history` σε
 * αναγνώσιμη μορφή, νεότερη πρώτη (ίδια σειρά με το api).
 *
 * Το ελληνικό label ανά κλειδί έρχεται από το schema του T44
 * (`useSettingsStore`) — η ίδια σελίδα μπορεί να ανοίξει χωρίς να έχει
 * περάσει ποτέ ο χειριστής από `/settings`, οπότε το schema φορτώνεται εδώ
 * αν λείπει· αν το `/settings` το έχει ήδη φέρει, το Pinia store το κρατά
 * και δεν ξαναχτυπά το api.
 */
useHead({ title: 'Ιστορικό' });

const history = useHistoryStore();
const settings = useSettingsStore();

/** `null` = καμία επιλογή, δείξε τα πάντα. */
const selectedKey = ref<string | null>(null);

onMounted(() => {
  void history.load();
  if (settings.schema === null) {
    void settings.load();
  }
});

function fieldOf(key: string): SettingsFormField | undefined {
  return settings.fields.find((field) => field.key === key);
}

/** Ελληνικό label από το schema — αν το κλειδί δεν είναι πια γνωστό, δείξε το raw. */
function labelOf(key: string): string {
  return fieldOf(key)?.label ?? key;
}

/** Όλα τα κλειδιά που εμφανίζονται έστω μία φορά στο ιστορικό — τροφή για το φίλτρο. */
const availableKeys = computed(() => {
  const keys = new Set<string>();
  for (const entry of history.entries) {
    for (const change of entry.changes) {
      keys.add(change.key);
    }
  }
  return [...keys].sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'el'));
});

const keyFilterItems = computed(() => [
  { label: 'Όλες οι ρυθμίσεις', value: null },
  ...availableKeys.value.map((key) => ({ label: labelOf(key), value: key })),
]);

/**
 * Client-side φίλτρο (v1, αρκεί): μια εγγραφή μένει ορατή όταν αγγίζει το
 * επιλεγμένο κλειδί έστω σε μία από τις αλλαγές της· μέσα σε αυτή δείχνουμε
 * **μόνο** τη σχετική αλλαγή, όχι όλες τις αλλαγές του ίδιου PUT.
 */
const filteredEntries = computed<SettingsHistoryEntry[]>(() => {
  if (selectedKey.value === null) {
    return history.entries;
  }
  return history.entries.filter((entry) =>
    entry.changes.some((change) => change.key === selectedKey.value),
  );
});

function changesOf(entry: SettingsHistoryEntry): SettingsHistoryEntry['changes'] {
  if (selectedKey.value === null) {
    return entry.changes;
  }
  return entry.changes.filter((change) => change.key === selectedKey.value);
}
</script>

<template>
  <UPageHeader
    title="Ιστορικό"
    description="Ποιος άλλαξε τι και πότε στις ρυθμίσεις του pipeline."
  />

  <div class="mt-6 space-y-4">
    <UAlert
      v-if="history.status === 'error'"
      color="error"
      icon="i-lucide-plug-zap"
      title="Το ιστορικό δεν φορτώθηκε"
      :description="history.error ?? ''"
      variant="subtle"
    >
      <template #actions>
        <UButton
          color="error"
          label="Δοκίμασε ξανά"
          variant="outline"
          @click="history.load()"
        />
      </template>
    </UAlert>

    <div
      v-if="history.status === 'loading' && history.entries.length === 0"
      class="space-y-3"
    >
      <USkeleton v-for="index in 3" :key="index" class="h-20 w-full" />
    </div>

    <template v-if="history.status === 'ready' || history.entries.length > 0">
      <p
        v-if="history.entries.length === 0"
        class="text-sm text-muted"
        data-testid="history-empty"
      >
        Καμία αλλαγή ρυθμίσεων ακόμη — ό,τι βλέπεις στις ρυθμίσεις είναι οι
        αρχικές τιμές.
      </p>

      <template v-else>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm text-muted">Φίλτρο ρύθμισης:</span>
          <USelectMenu
            :items="keyFilterItems"
            :model-value="selectedKey"
            value-key="value"
            class="w-64"
            data-testid="history-key-filter"
            @update:model-value="selectedKey = $event"
          />
        </div>

        <p
          v-if="filteredEntries.length === 0"
          class="text-sm text-muted"
          data-testid="history-filter-empty"
        >
          Καμία αλλαγή για αυτή τη ρύθμιση.
        </p>

        <ol v-else class="space-y-4">
          <li
            v-for="entry in filteredEntries"
            :key="entry.version"
            class="rounded-lg border border-default p-4"
            data-testid="history-entry"
          >
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span class="font-medium">{{ formatDateTime(entry.changedAt) }}</span>
              <UBadge color="neutral" :label="`v${entry.version}`" size="sm" variant="subtle" />
              <span class="text-muted">{{ entry.changedBy }}</span>
            </div>

            <ul class="mt-3 space-y-3">
              <li v-for="change in changesOf(entry)" :key="change.key">
                <div class="text-sm font-medium" :title="change.key">
                  {{ labelOf(change.key) }}
                </div>
                <HistoryDiff :change="change" :control-type="fieldOf(change.key)?.control.type" />
              </li>
            </ul>
          </li>
        </ol>

        <UButton
          v-if="history.hasMore"
          color="neutral"
          label="Περισσότερα"
          variant="outline"
          :loading="history.status === 'loading'"
          @click="history.loadMore()"
        />
      </template>
    </template>
  </div>
</template>
