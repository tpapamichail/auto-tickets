import { fileURLToPath } from 'node:url';

/**
 * Ο Nuxt 4.5 γράφει στο παραγόμενο tsconfig ένα Volar plugin
 * (`vue-router/volar/sfc-route-blocks`) που το vue-router **δεν εξάγει** σε καμία
 * έκδοση 4.5/4.6 — το `exports` του έχει μόνο `./vetur/*`, και το αρχείο δεν
 * υπάρχει καν στο πακέτο. Κάθε `pnpm typecheck` έβγαζε γι' αυτό ένα
 * `ERR_PACKAGE_PATH_NOT_EXPORTED` με stack trace: θόρυβος που δεν ρίχνει το exit
 * code, αλλά πνίγει τα πραγματικά σφάλματα τύπων.
 *
 * Το plugin τυποποιεί `<route>` custom blocks μέσα σε SFC — δεν χρησιμοποιούμε
 * κανένα, οπότε το αφαιρούμε **ονομαστικά** από το tsconfig που παράγεται.
 *
 * Το πότε είναι όλη η δυσκολία. Το plugin το προσθέτει το built-in pages module
 * σε δικό του `prepare:types`, και τόσο τα `hooks:` του config όσο και ένα
 * σκέτο `nuxt.hook()` μέσα σε inline module τρέχουν **πριν** από αυτό — τα είδαμε
 * να βλέπουν `vueCompilerOptions: undefined`. Η εγγραφή γίνεται γι' αυτό μέσα σε
 * `modules:done`, ώστε ο listener μας να μπει τελευταίος στη σειρά.
 *
 * Όταν διορθωθεί ανάντη (ή προστεθεί το export), το filter δεν βρίσκει τίποτα
 * και ο κώδικας παύει μόνος του να κάνει οτιδήποτε.
 */
type TsConfigWithVue = {
  vueCompilerOptions?: { plugins?: string[] };
};

const dropMissingVolarPlugin = (
  _options: unknown,
  nuxt: {
    hook: {
      (name: 'modules:done', fn: () => void): void;
      (
        name: 'prepare:types',
        fn: (context: { tsConfig: TsConfigWithVue }) => void,
      ): void;
    };
  },
): void => {
  nuxt.hook('modules:done', () => {
    nuxt.hook('prepare:types', ({ tsConfig }) => {
      const plugins = tsConfig.vueCompilerOptions?.plugins;

      if (plugins !== undefined) {
        tsConfig.vueCompilerOptions!.plugins = plugins.filter(
          (plugin) => plugin !== 'vue-router/volar/sfc-route-blocks',
        );
      }
    });
  });
};

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',

  /**
   * Το `@auto-tickets/shared` δείχνει στο `dist/`, που χτίζεται με `tsc` σε
   * **CommonJS** για χάρη του Nest. Ο browser όμως ζητά ESM: ένα
   * `import { PROCESSED_MESSAGE_STATUSES }` έσπαγε στο `nuxt dev` με «does not
   * provide an export named ...», γιατί το vite δεν προ-επεξεργάζεται linked
   * workspace packages. Το alias δείχνει κατευθείαν στην πηγή — TypeScript που
   * ο Nuxt μεταγλωττίζει ούτως ή άλλως — και ως παράπλευρο όφελος το web δεν
   * χρειάζεται πια build του shared για να χτιστεί.
   */
  alias: {
    '@auto-tickets/shared': fileURLToPath(
      new URL('../../packages/shared/src/index.ts', import.meta.url),
    ),
  },

  /**
   * SPA (D22): τοπικό εργαλείο ενός χειριστή — κανένα SEO, κανένας κρύος first
   * paint που να μετράει. Ένα mental model: Pinia stores + polling.
   */
  ssr: false,

  /** Το `dropMissingVolarPlugin` **τελευταίο** — δες το σχόλιο στην κορυφή. */
  modules: ['@nuxt/ui', '@pinia/nuxt', dropMissingVolarPlugin],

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
