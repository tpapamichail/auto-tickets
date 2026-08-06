import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * Δύο projects, γιατί τα tests του web είναι δύο διαφορετικά πράγματα:
 *
 * - **`unit`** — ό,τι έχει λογική (proxy helper, stores, μορφοποίηση) τρέχει σε
 *   καθαρό vitest με ρητά imports, ώστε ο κύκλος TDD να μετριέται σε δέκατα.
 * - **`components`** — τα `.vue` δεν μεταγλωττίζονται χωρίς τον vue plugin, και
 *   τα Nuxt UI components δεν υπάρχουν χωρίς Nuxt runtime. Αυτά τα δίνει το
 *   `@nuxt/test-utils` (`vitest.nuxt.config.ts`), με κόστος ~2s στο boot που
 *   πληρώνεται μία φορά ανά run — και μόνο για τα components.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['{app,server}/**/*.spec.ts'],
          exclude: [
            '**/node_modules/**',
            'app/components/**/*.spec.ts',
            'app/pages/**/*.spec.ts',
          ],
          globals: false,
        },
        resolve: {
          alias: aliases(),
        },
      },
      './vitest.nuxt.config.ts',
    ],
  },
});

export function aliases(): Record<string, string> {
  return {
    '~': fileURLToPath(new URL('./app', import.meta.url)),
    '@': fileURLToPath(new URL('./app', import.meta.url)),
    /**
     * Το `@auto-tickets/shared` δείχνει στο `dist/`, που υπάρχει μόνο μετά από
     * build. Τα tests διαβάζουν κατευθείαν την πηγή: ο κύκλος TDD δεν
     * επιτρέπεται να εξαρτάται από build artifact άλλου package — και οι
     * closed λίστες τιμών (statuses, decision paths) είναι **runtime** τιμές,
     * όχι μόνο τύποι.
     */
    '@auto-tickets/shared': fileURLToPath(
      new URL('../../packages/shared/src/index.ts', import.meta.url),
    ),
  };
}
