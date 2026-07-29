/**
 * Ο υπολογισμός του στόχου του Nitro proxy — χωρισμένος από τον handler ώστε
 * να είναι δοκιμάσιμος χωρίς event.
 *
 * Το `Authorization` μπαίνει **εδώ**, στον server: ο browser μιλά μόνο στο
 * `/api/**` του ίδιου origin και δεν βλέπει ποτέ το token (D22).
 */

export interface ProxyTargetOptions {
  /** `NUXT_API_BASE_URL` — π.χ. `http://localhost:3000`. */
  readonly apiBaseUrl: string;
  /** Ό,τι έμεινε μετά το `/api/` — string ή τα τμήματα του catch-all route. */
  readonly path: string | string[];
  /** Το query string με το `?` του, ή κενό. */
  readonly search: string;
  /** `NUXT_ADMIN_BEARER_TOKEN` — κενό σημαίνει «κανένα header». */
  readonly token: string;
}

export interface ProxyTarget {
  readonly url: string;
  readonly headers: Record<string, string>;
}

export function buildProxyTarget(options: ProxyTargetOptions): ProxyTarget {
  const base = trimTrailingSlashes(options.apiBaseUrl);
  const path = normalizePath(options.path);
  const search = normalizeSearch(options.search);

  const headers: Record<string, string> = {};
  if (options.token !== '') {
    // Κενό token → καθόλου header. Ένα `Bearer ` θα έφτανε στον BearerGuard ως
    // «λάθος token» αντί για «δεν ρυθμίστηκε token», δηλαδή θα έκρυβε την αιτία.
    headers.authorization = `Bearer ${options.token}`;
  }

  return {
    url: `${base}${path === '' ? '' : `/${path}`}${search}`,
    headers,
  };
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function normalizePath(path: string | string[]): string {
  const joined = Array.isArray(path) ? path.join('/') : path;
  return joined.replace(/^\/+/, '').replace(/\/+$/, '');
}

function normalizeSearch(search: string): string {
  if (search === '' || search === '?') {
    return '';
  }
  return search.startsWith('?') ? search : `?${search}`;
}
