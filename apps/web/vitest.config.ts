import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * Τα tests του web τρέχουν σε καθαρό vitest, όχι στο `nuxt` environment: ό,τι
 * έχει λογική (proxy helper, health store) γράφεται ως απλή μονάδα με ρητά
 * imports, ώστε ο κύκλος TDD να μετριέται σε δέκατα και όχι σε δεκάδες
 * δευτερόλεπτα. Το `@nuxt/test-utils` μένει διαθέσιμο για component tests που
 * θα χρειαστούν πραγματικό Nuxt runtime (T44+).
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['{app,server}/**/*.spec.ts'],
    globals: false,
  },
  resolve: {
    alias: {
      '~': fileURLToPath(new URL('./app', import.meta.url)),
      '@': fileURLToPath(new URL('./app', import.meta.url)),
    },
  },
});
