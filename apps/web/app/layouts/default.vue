<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui';

import { useHealthStore } from '~/stores/health';

/**
 * Το κέλυφος της εφαρμογής: sidebar πλοήγησης + banner κατάστασης.
 *
 * Η λίστα της πλοήγησης ζει **μόνο εδώ**, ώστε τα T44–T47 να προσθέτουν
 * περιεχόμενο στις σελίδες τους χωρίς να αγγίζουν το ίδιο αρχείο.
 */
const links: NavigationMenuItem[] = [
  { label: 'Dashboard', icon: 'i-lucide-layout-dashboard', to: '/' },
  { label: 'Triage', icon: 'i-lucide-inbox', to: '/triage' },
  { label: 'Replay', icon: 'i-lucide-flask-conical', to: '/replay' },
  { label: 'Ρυθμίσεις', icon: 'i-lucide-settings', to: '/settings' },
  { label: 'Ιστορικό', icon: 'i-lucide-history', to: '/history' },
];

const health = useHealthStore();

onMounted(() => health.start());
onBeforeUnmount(() => health.stop());
</script>

<template>
  <UDashboardGroup>
    <UDashboardSidebar collapsible resizable>
      <template #header>
        <span class="font-semibold">auto-tickets</span>
      </template>

      <template #default>
        <UNavigationMenu orientation="vertical" :items="links" />
      </template>
    </UDashboardSidebar>

    <UDashboardPanel>
      <template #header>
        <UDashboardNavbar>
          <template #leading>
            <UDashboardSidebarCollapse />
          </template>
        </UDashboardNavbar>
        <HealthBanner />
      </template>

      <template #body>
        <slot />
      </template>
    </UDashboardPanel>
  </UDashboardGroup>
</template>
