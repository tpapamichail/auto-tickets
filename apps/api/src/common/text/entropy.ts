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
/**
 * Διεύθυνση email (T97): local part, `@`, domain με τουλάχιστον μία τελεία
 * και TLD ≥2 γραμμάτων. Αγκυρωμένο στο ολόκληρο token — δεν αρκεί ένα `@`
 * κάπου μέσα. Το `.` επιτρέπεται μέσα στο local part (`dimitris.papadopoulos`).
 */
const EMAIL_PATTERN = /^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
/** Ελληνικό block Unicode (μονοτονικό + πολυτονικό). */
const GREEK_LETTER_PATTERN = /[Ͱ-Ͽἀ-῿]/u;

/* ───────── δομημένος κώδικας και μονοπάτια — όχι τυχαίες τιμές (T61) ─────── */

/**
 * Ο entropy scanner υπάρχει για **τυχαίες** συμβολοσειρές. Ο δομημένος κώδικας
 * έχει ψηλή εντροπία επειδή ανακατεύει πεζά, κεφαλαία, ψηφία και σύμβολα — αλλά
 * δεν είναι τυχαίος και δεν είναι μυστικό. Ένα σκέτο PHP stack trace
 * (`…/class-wc-order.php(1200): WC_Order->get_items('line_item')`) είναι από τα
 * συχνότερα αιτήματα web hosting, και πριν το T61 σβηνόταν ολόκληρο.
 *
 * Το τίμημα είναι ρητό (D25, γνωστό κενό 15): ένα base64 μυστικό που περιέχει
 * `/` δεν πιάνεται πια από τη στρώση 1β. Το `/` ανήκει και στο αλφάβητο του
 * base64. Η στρώση 1 (προθέματα providers, JWT, connection strings) και η 1α
 * (λέξη-κλειδί δίπλα) δεν εξαρτώνται από την εντροπία και μένουν αμετάβλητες.
 */
const PATH_SEPARATOR_PATTERN = /\//;

/** Γνωστές καταλήξεις αρχείων, ≥2 χαρακτήρων ώστε να μη ταιριάζουν κατά τύχη. */
const CODE_FILE_EXTENSION_PATTERN =
  /\.(?:php\d?|jsx?|tsx?|mjs|cjs|py|rb|pl|cgi|sh|bash|sql|log|txt|csv|ya?ml|json|xml|html?|css|scss|less|ini|conf|cnf|htaccess|env|twig|tpl|blade|inc|java|go|rs|vue|zip|tar|gz)\b/i;

/** PHP/C++ member access (`->`) ή static call (`::`). */
const MEMBER_ACCESS_PATTERN = /->|::/;

/**
 * Κλήση συνάρτησης ή δεικτοδότηση: το `(` απαιτείται **κολλημένο σε
 * αναγνωριστικό** (`get_items('line_item')`, `wp-db.php(2056)`). Έτσι ένα
 * μυστικό απλώς μέσα σε παρενθέσεις —`(Xk9#…zA1)`— δεν περνά ως «κώδικας».
 */
const FUNCTION_CALL_PATTERN = /[A-Za-z0-9_]\([^()]*\)/;

function isCodeOrPath(token: string): boolean {
  if (PATH_SEPARATOR_PATTERN.test(token)) return true;
  if (CODE_FILE_EXTENSION_PATTERN.test(token)) return true;
  if (MEMBER_ACCESS_PATTERN.test(token)) return true;
  return FUNCTION_CALL_PATTERN.test(token);
}

/* ────────────────────── περιβάλλουσα στίξη (T61 §3β) ────────────────────── */

/**
 * Στίξη που περιβάλλει ένα token μέσα σε πρόταση χωρίς να του ανήκει. Πριν το
 * T61 το allowlist ελεγχόταν πάνω στο ολόκληρο whitespace-delimited token,
 * οπότε το `(3f8a…f0a1)` σβηνόταν ως μυστικό ενώ το ίδιο SHA με κενά γύρω του
 * περνούσε καθαρό.
 */
const PUNCTUATION_CLASS = String.raw`[()\[\]{}<>,.;:!?"']`;
const LEADING_PUNCTUATION = new RegExp(String.raw`^${PUNCTUATION_CLASS}+`);
const TRAILING_PUNCTUATION = new RegExp(String.raw`${PUNCTUATION_CLASS}+$`);

interface TrimmedToken {
  /** Θέση του καθαρού token **μέσα στο** token εισόδου. */
  readonly offset: number;
  readonly value: string;
}

function trimSurroundingPunctuation(token: string): TrimmedToken {
  const offset = LEADING_PUNCTUATION.exec(token)?.[0].length ?? 0;
  const rest = token.slice(offset);
  const trailing = TRAILING_PUNCTUATION.exec(rest)?.[0].length ?? 0;
  return { offset, value: rest.slice(0, rest.length - trailing) };
}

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
 * domain/URL, διεύθυνση email (T97, D25 κενό 2 — emails πελατών δεν
 * αφαιρούνται), και οτιδήποτε περιέχει ελληνικό γράμμα (σύνθετη ελληνική λέξη
 * ή πολυτονικό κείμενο έχει ψηλή εντροπία χωρίς να είναι τυχαίο).
 *
 * Οι έλεγχοι hex/base64 «χωρίς 3η κατηγορία» είναι ήδη καλυμμένοι από τον
 * κανόνα κατηγοριών παρακάτω — μένουν εδώ ρητά, με το ίδιο guard, ώστε να
 * είναι τεκμηριωμένοι και τεσταρισμένοι ξεχωριστά χωρίς να αλλάζουν καμία
 * απόφαση.
 */
function isAllowlisted(token: string): boolean {
  if (GREEK_LETTER_PATTERN.test(token)) return true;
  if (isCodeOrPath(token)) return true;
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
  if (EMAIL_PATTERN.test(token)) return true;
  return false;
}

/**
 * Συντηρητικά: μήκος ≥ 20, εντροπία > 3.5 bits/char, ≥ 3 από τις 4
 * κατηγορίες (lower/upper/digit/symbol). Ο στόχος είναι λίγα false positives
 * — προτιμάμε να μη σβήσουμε κάτι παρά να σβήσουμε κάτι αθώο.
 */
function looksRandom(token: string): boolean {
  if (token.length < MIN_SECRET_LENGTH) return false;
  if (shannonEntropy(token) <= ENTROPY_THRESHOLD) return false;
  return countCategories(token) >= MIN_CATEGORIES;
}

/** Πού μέσα στο token βρίσκεται το μυστικό, χωρίς την περιβάλλουσα στίξη. */
export interface EntropySecretSpan {
  readonly offset: number;
  readonly length: number;
}

/**
 * Το μοναδικό σημείο απόφασης της στρώσης 1β: επιστρέφει το **span** του
 * μυστικού μέσα στο token, ή `null` αν το token δεν είναι μυστικό.
 *
 * Η σειρά έχει σημασία:
 *
 * 1. Το allowlist ρωτιέται **και** για το ακέραιο token **και** για το token
 *    χωρίς στίξη. Το πρώτο κρατά σχήματα όπου η στίξη είναι μέρος τους
 *    (message-id `<…@…>`), το δεύτερο διορθώνει το κενό 14 του D25
 *    (`(3f8a…f0a1)` και `3f8a…f0a1).`).
 * 2. Αν το token χωρίς στίξη μοιάζει τυχαίο, το span καλύπτει **μόνο** αυτό —
 *    η στίξη μένει στο κείμενο.
 * 3. Αλλιώς κρίνεται το ακέραιο token. Το `!` είναι νόμιμος χαρακτήρας
 *    κωδικού: χωρίς αυτό το βήμα, ένα `Xk9$…Zs1!` των 20 χαρακτήρων θα έπεφτε
 *    στους 19 και θα ξέφευγε τελείως. Το κόψιμο της στίξης δεν επιτρέπεται να
 *    **χάνει** μυστικά, μόνο να μη σβήνει αθώα.
 */
export function findEntropySecret(token: string): EntropySecretSpan | null {
  const trimmed = trimSurroundingPunctuation(token);
  if (isAllowlisted(token) || isAllowlisted(trimmed.value)) return null;
  if (looksRandom(trimmed.value)) {
    return { offset: trimmed.offset, length: trimmed.value.length };
  }
  if (looksRandom(token)) return { offset: 0, length: token.length };
  return null;
}

/** Predicate μορφή του `findEntropySecret()` — «είναι μυστικό αυτό το token;». */
export function isHighEntropySecret(token: string): boolean {
  return findEntropySecret(token) !== null;
}
