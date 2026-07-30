/** Bits ανά χαρακτήρα βάσει συχνότητας χαρακτήρων: -Σ p·log2(p). */
export function shannonEntropy(token: string): number {
  if (token.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const char of token) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }

  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Ένα συνηθισμένο ελληνικό/αγγλικό κείμενο κινείται γύρω στα 2–3 bits/char
 * (τα γράμματα δεν είναι ισοπίθανα), ενώ μια τυχαία συμβολοσειρά από ~64
 * σύμβολα πλησιάζει το 6. Το 3.5 κάθεται στο κενό ανάμεσα, πιο κοντά στο
 * κείμενο, ώστε το λάθος να πέφτει προς το «δεν σβήνω» (false negative
 * αποδεκτό, false positive όχι).
 */
const ENTROPY_THRESHOLD = 3.5;
const MIN_SECRET_LENGTH = 20;
const MIN_CATEGORIES = 3;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Git SHA-1 (40 hex) ή SHA-256 (64 hex) πλήρες. */
const SHA_LONG_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
/** Σύντομο git SHA prefix, όπως εμφανίζεται σε logs/commit messages. */
const SHA_SHORT_PATTERN = /^[0-9a-f]{7,12}$/i;
const HEX_PLAIN_PATTERN = /^[0-9a-f]+$/i;
const BASE64_PLAIN_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MESSAGE_ID_PATTERN = /^<[^<>@\s]+@[^<>@\s]+>$/;
/** Content-type boundary markers, π.χ. `----=_Part_123` ή `--__abc__`. */
const BOUNDARY_PATTERN = /^-{2,4}=_Part_|^--__/;
/** DKIM/ARC signature values ξεκινούν πάντα με `v=<αριθμός>; a=...`. */
const DKIM_PATTERN = /^v=\d+;\s*a=/i;
const DOMAIN_OR_URL_PATTERN =
  /^(?:https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i;
/** Ελληνικό block Unicode (μονοτονικό + πολυτονικό). */
const GREEK_LETTER_PATTERN = /[Ͱ-Ͽἀ-῿]/u;

function countCategories(token: string): number {
  let categories = 0;
  if (/[a-z]/.test(token)) categories += 1;
  if (/[A-Z]/.test(token)) categories += 1;
  if (/[0-9]/.test(token)) categories += 1;
  if (/[^a-zA-Z0-9]/.test(token)) categories += 1;
  return categories;
}

/**
 * Allowlist γνωστών σχημάτων που ΔΕΝ είναι μυστικά παρότι μοιάζουν τυχαία:
 * UUID, git SHA, message-id, content-type boundary, DKIM/ARC signature,
 * domain/URL, και οτιδήποτε περιέχει ελληνικό γράμμα (σύνθετη ελληνική λέξη ή
 * πολυτονικό κείμενο έχει ψηλή εντροπία χωρίς να είναι τυχαίο).
 *
 * Οι έλεγχοι hex/base64 «χωρίς 3η κατηγορία» είναι ήδη καλυμμένοι από τον
 * κανόνα κατηγοριών παρακάτω — μένουν εδώ ρητά, με το ίδιο guard, ώστε να
 * είναι τεκμηριωμένοι και τεσταρισμένοι ξεχωριστά χωρίς να αλλάζουν καμία
 * απόφαση.
 */
function isAllowlisted(token: string): boolean {
  if (GREEK_LETTER_PATTERN.test(token)) return true;
  if (UUID_PATTERN.test(token)) return true;
  if (SHA_LONG_PATTERN.test(token)) return true;
  if (SHA_SHORT_PATTERN.test(token)) return true;
  if (HEX_PLAIN_PATTERN.test(token) && countCategories(token) < MIN_CATEGORIES)
    return true;
  if (
    BASE64_PLAIN_PATTERN.test(token) &&
    countCategories(token) < MIN_CATEGORIES
  )
    return true;
  if (MESSAGE_ID_PATTERN.test(token)) return true;
  if (BOUNDARY_PATTERN.test(token)) return true;
  if (DKIM_PATTERN.test(token)) return true;
  if (DOMAIN_OR_URL_PATTERN.test(token)) return true;
  return false;
}

/**
 * Συντηρητικά: μήκος ≥ 20, εντροπία > 3.5 bits/char, ≥ 3 από τις 4
 * κατηγορίες (lower/upper/digit/symbol). Ο στόχος είναι λίγα false positives
 * — προτιμάμε να μη σβήσουμε κάτι παρά να σβήσουμε κάτι αθώο.
 */
export function isHighEntropySecret(token: string): boolean {
  if (isAllowlisted(token)) return false;
  if (token.length < MIN_SECRET_LENGTH) return false;
  if (shannonEntropy(token) <= ENTROPY_THRESHOLD) return false;
  return countCategories(token) >= MIN_CATEGORIES;
}
