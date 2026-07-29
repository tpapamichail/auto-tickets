import { buildProxyTarget } from '../utils/proxy-target';

// Τα `defineEventHandler`, `proxyRequest`, `getRouterParam`, `getRequestURL`
// και `useRuntimeConfig` έρχονται από τα auto-imports του Nitro.

/**
 * Το **μόνο** μονοπάτι από τον browser προς το backend (D22).
 *
 * Ο browser χτυπά `/api/**` στο ίδιο origin· εδώ προστίθεται το
 * `Authorization: Bearer ...` από το server-side runtimeConfig και το αίτημα
 * προωθείται αυτούσιο (μέθοδος, σώμα, query, status code, σώμα απάντησης).
 * Έτσι το token δεν φεύγει ποτέ από τον server και ο `BearerGuard` του api
 * μένει ως έχει — καμία CORS ρύθμιση, καμία χαλάρωση στο backend.
 *
 * Με το backend κάτω, το `proxyRequest` απαντά μόνο του **502** — ρητό
 * σφάλμα που το health store διαβάζει ως `down`, όχι λευκή σελίδα.
 */
export default defineEventHandler((event) => {
  const config = useRuntimeConfig(event);

  const target = buildProxyTarget({
    apiBaseUrl: config.apiBaseUrl,
    path: getRouterParam(event, 'path') ?? '',
    search: getRequestURL(event).search,
    token: config.adminBearerToken,
  });

  return proxyRequest(event, target.url, { headers: target.headers });
});
