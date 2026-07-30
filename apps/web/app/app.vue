<script setup lang="ts">
useHead({
  htmlAttrs: { lang: 'el' },
  titleTemplate: (title?: string) =>
    title ? `${title} · auto-tickets` : 'auto-tickets',
});
</script>

<template>
  <UApp>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
