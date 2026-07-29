/**
 * Exponential backoff **με jitter** για τις επαναλήψεις των HTTP clients
 * (Zoho Mail/Desk — T09/T10).
 *
 * ## Γιατί jitter
 *
 * Χωρίς jitter, όλοι οι workers που φάγανε 429 την ίδια στιγμή
 * ξαναχτυπούν το API **ταυτόχρονα** στα 200ms, στα 400ms κ.ο.κ. — το
 * γνωστό thundering herd, που παρατείνει το rate limiting αντί να το
 * λύσει. Το jitter σκορπίζει τις επαναλήψεις στον χρόνο.
 *
 * ## Ποιο jitter: «equal jitter»
 *
 * `delay = exp/2 + random() * exp/2`, όπου `exp = min(maxMs, base·2^n)`.
 *
 * Επιλέχθηκε αντί για «full jitter» (`random() * exp`) επειδή το full
 * jitter μπορεί να δώσει σχεδόν **μηδενική** αναμονή σε 429 — δηλαδή
 * αμέσως άλλο ένα 429, καίγοντας τζάμπα μία από τις 5 προσπάθειες. Το
 * equal jitter εγγυάται κάτω όριο `exp/2` και κρατά ταυτόχρονα το μισό
 * παράθυρο τυχαίο.
 *
 * ## Ελεγξιμότητα
 *
 * Η γεννήτρια τυχαιότητας είναι **παράμετρος** (`random`), όχι σκέτο
 * `Math.random()`. Έτσι τα tests είναι ντετερμινιστικά και μπορούν να
 * αποδείξουν ότι το jitter όντως εφαρμόζεται.
 */

/** Καθυστέρηση-βάση της πρώτης επανάληψης (πριν το jitter). */
export const DEFAULT_BACKOFF_BASE_MS = 200;

/** Ανώτατο παράθυρο αναμονής· ο εκθέτης δεν το ξεπερνά ποτέ. */
export const DEFAULT_BACKOFF_MAX_MS = 30_000;

export interface BackoffOptions {
  /** Βάση του εκθετικού· default {@link DEFAULT_BACKOFF_BASE_MS}. */
  readonly baseMs?: number;
  /** Πλαφόν πριν το jitter· default {@link DEFAULT_BACKOFF_MAX_MS}. */
  readonly maxMs?: number;
  /** Τυχαιότητα στο `[0, 1)`· default `Math.random`. */
  readonly random?: () => number;
}

export type Sleep = (ms: number) => Promise<void>;

/**
 * Καθυστέρηση για την επανάληψη `attempt` (0 = πρώτη επανάληψη, δηλαδή
 * μετά την πρώτη αποτυχία). Τιμές αρνητικές ή μη ακέραιες θεωρούνται 0 —
 * ένας λάθος μετρητής δεν πρέπει να δίνει NaN αναμονή.
 */
export function backoffDelayMs(
  attempt: number,
  options: BackoffOptions = {},
): number {
  const {
    baseMs = DEFAULT_BACKOFF_BASE_MS,
    maxMs = DEFAULT_BACKOFF_MAX_MS,
    random = Math.random,
  } = options;

  const step = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const ceiling = Math.min(maxMs, baseMs * 2 ** step);
  const half = ceiling / 2;

  return Math.round(half + random() * half);
}

/**
 * `Retry-After` σε χιλιοστά, όταν ο server μας λέει ρητά πόσο να
 * περιμένουμε. Υποστηρίζεται **μόνο** η μορφή delta-seconds· η μορφή
 * HTTP-date αγνοείται (`null`), γιατί εξαρτάται από το ρολόι του server
 * και θα ήταν χειρότερη εκτίμηση από το δικό μας backoff.
 *
 * Το αποτέλεσμα περιορίζεται στο `maxMs`: ένα `Retry-After: 3600` δεν
 * επιτρέπεται να κρατήσει έναν worker κολλημένο για μία ώρα.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  maxMs: number = DEFAULT_BACKOFF_MAX_MS,
): number | null {
  if (header === null || header === undefined) {
    return null;
  }

  const seconds = Number(header.trim());
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }

  return Math.min(maxMs, Math.round(seconds * 1000));
}

/** Default υλοποίηση αναμονής· στα tests αντικαθίσταται με stub. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
