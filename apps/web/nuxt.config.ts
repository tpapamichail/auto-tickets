import { fileURLToPath } from 'node:url';

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',

  /**
   * Το `@auto-sales/shared` δείχνει στο `dist/`, που χτίζεται με `tsc` σε
   * **CommonJS** για χάρη του Nest. Ο browser όμως ζητά ESM: ένα
   * `import { PROCESSED_MESSAGE_STATUSES }` έσπαγε στο `nuxt dev` με «does not
   * provide an export named ...», γιατί το vite δεν προ-επεξεργάζεται linked
   * workspace packages. Το alias δείχνει κατευθείαν στην πηγή — TypeScript που
   * ο Nuxt μεταγλωττίζει ούτως ή άλλως — και ως παράπλευρο όφελος το web δεν
   * χρειάζεται πια build του shared για να χτιστεί.
   */
  alias: {
    '@auto-sales/shared': fileURLToPath(
      new URL('../../packages/shared/src/index.ts', import.meta.url),
    ),
  },

  /**
   * SPA (D22): τοπικό εργαλείο ενός χειριστή — κανένα SEO, κανένας κρύος first
   * paint που να μετράει. Ένα mental model: Pinia stores + polling.
   */
  ssr: false,

  modules: ['@nuxt/ui', '@pinia/nuxt'],

  css: ['~/assets/css/main.css'],

  devtools: { enabled: true },

  /** Το api κρατά την 3000· το web σηκώνεται δίπλα του. */
  devServer: {
    host: 'localhost',
    port: 3001,
  },

  /**
   * **Server-side μόνο.** Τίποτα από αυτά δεν μπαίνει σε `public`: το
   * `adminBearerToken` που θα κατέληγε στο client bundle θα ακύρωνε ολόκληρο
   * τον λόγο ύπαρξης του proxy (D22).
   */
  runtimeConfig: {
    apiBaseUrl: 'http://localhost:3000',
    adminBearerToken: '',
  },

  typescript: {
    typeCheck: false,
  },
});
