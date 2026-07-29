// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',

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
