<script setup lang="ts">
useHead({
  htmlAttrs: { lang: 'el' },
  titleTemplate: (title?: string) =>
    title ? `${title} · auto-sales` : 'auto-sales',
});
</script>

<template>
  <UApp>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
