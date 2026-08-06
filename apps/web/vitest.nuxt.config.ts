import { defineVitestConfig } from '@nuxt/test-utils/config';

import { aliases } from './vitest.config';

/**
 * Το project των components: πραγματικό Nuxt runtime, ώστε τα `U*` του Nuxt UI
 * να αποδίδονται όπως στην εφαρμογή. Χωρίς αυτό δεν υπάρχει ούτε ο vue plugin
 * για τα `.vue`, οπότε κάθε component test θα ήταν αντιγραφή του template σε
 * string — δηλαδή test του αντιγράφου, όχι του component.
 *
 * Και οι σελίδες είναι `.vue` με Nuxt UI μέσα τους: ό,τι ζωγραφίζεται τρέχει
 * εδώ, ό,τι είναι λογική (stores, utils) στο `unit`.
 */
export default defineVitestConfig({
  test: {
    name: 'components',
    environment: 'nuxt',
    include: ['app/{components,pages}/**/*.spec.ts'],
    globals: false,
  },
  resolve: {
    alias: aliases(),
  },
});
