export type RedactionType = 'password' | 'iban' | 'card' | 'afm' | 'cvv';

export interface RedactionHit {
  readonly type: RedactionType;
  readonly index: number;
  readonly length: number;
}

export interface RedactionResult {
  readonly text: string;
  readonly hits: RedactionHit[];
}

const PLACEHOLDER = '[REDACTED]';

/**
 * Ελληνικοί τόνοι/διαλυτικά → βασικό γράμμα, 1 χαρακτήρας προς 1 χαρακτήρα.
 * Το `String.prototype.toLowerCase()` κρατά τον τόνο (`ΚΩΔΙΚΌΣ` → `κωδικός`),
 * ενώ τα ελληνικά κεφαλαία στην πράξη γράφονται **χωρίς** τόνο (`ΚΩΔΙΚΟΣ`).
 * Χωρίς αυτό το mapping ένα `/κωδικός/i` δεν πιάνει το `ΚΩΔΙΚΟΣ` και το
 * αντίστροφο.
 */
const GREEK_FOLD: ReadonlyMap<string, string> = new Map([
  ['ά', 'α'],
  ['έ', 'ε'],
  ['ή', 'η'],
  ['ί', 'ι'],
  ['ό', 'ο'],
  ['ύ', 'υ'],
  ['ώ', 'ω'],
  ['ϊ', 'ι'],
  ['ϋ', 'υ'],
  ['ΐ', 'ι'],
  ['ΰ', 'υ'],
  ['ς', 'σ'],
]);

/**
 * Πεζά + χωρίς τόνους, **διατηρώντας το μήκος**: κάθε χαρακτήρας του
 * αποτελέσματος αντιστοιχεί στον χαρακτήρα της ίδιας θέσης στο input, ώστε τα
 * indexes των matches να ισχύουν αυτούσια πάνω στο αρχικό κείμενο.
 */
function fold(text: string): string {
  let out = '';
  for (const char of text) {
    const lower = char.toLowerCase();
    // Λίγοι χαρακτήρες (π.χ. 'İ') μεγαλώνουν στο lowercase — τους αφήνουμε ως
    // έχουν για να μη χαλάσει η αντιστοίχιση θέσεων.
    const safe = lower.length === char.length ? lower : char;
    out += GREEK_FOLD.get(safe) ?? safe;
  }
  return out;
}

interface Span {
  readonly type: RedactionType;
  readonly index: number;
  readonly length: number;
}

/**
 * Οι λέξεις-κλειδιά είναι γραμμένες **folded** (πεζά, χωρίς τόνους) γιατί
 * εφαρμόζονται πάνω στο folded κείμενο. Οι ελληνικές δέχονται λίγες καταλήξεις
 * (`κωδικός`, `κωδικό`, `κωδικού`, `συνθηματικό`…) με φραγμένο μήκος, ώστε το
 * μοτίβο να μη «γλιστράει» σε άσχετη λέξη.
 */
const PASSWORD_KEYWORD = String.raw`(?:passwords?|passwd|pwd|pass|κωδικ[οα]\p{L}{0,2}|συνθηματικ[οα]\p{L}{0,2})`;

/**
 * Λέξη-κλειδί κωδικού, προαιρετικό `:`/`=`, και ό,τι ακολουθεί ως το τέλος
 * γραμμής. Τα lookaround φράγματα κρατούν το match σε ολόκληρη λέξη.
 *
 * Ανάμεσα στη λέξη-κλειδί και το `:` χωρούν ως δύο ακόμη λέξεις («ο κωδικός
 * **του panel**: …», «κωδικός **πρόσβασης**: …»), αλλά **μόνο** όταν υπάρχει
 * διαχωριστικό. Έτσι δεν καταπίνεται μια πρόταση σαν «ο κωδικός σας θα σταλεί
 * στο email: …», όπου το `:` απέχει πολύ περισσότερο.
 */
const PASSWORD_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${PASSWORD_KEYWORD}(?![\p{L}\p{N}])` +
    String.raw`(?:(?:[ \t]+\p{L}+){0,2}[ \t]*([:=]))?[ \t]*(\S[^\n\r]*)`,
  'giu',
);

/**
 * Χωρίς `:`/`=` δεν ξέρουμε αν ακολουθεί κωδικός ή απλή πρόταση
 * («reset my password and…»). Δεχόμαστε μόνο **μία** λέξη ως το τέλος γραμμής
 * που μοιάζει με credential: έχει ψηφίο ή σύμβολο, ή είναι αρκετά μεγάλη.
 * Η αντίστροφη επιλογή —να σβήνουμε ολόκληρη την πρόταση— στερεί context από
 * το LLM και στέλνει το email σε review χωρίς λόγο.
 */
function looksLikeSecret(value: string): boolean {
  if (/\s/.test(value)) return false;
  if (value.length < 4) return false;
  return (
    /[\p{N}]/u.test(value) || /[^\p{L}\p{N}]/u.test(value) || value.length >= 10
  );
}

function findPasswords(folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(PASSWORD_PATTERN)) {
    const [whole, delimiter, value] = match;
    if (value === undefined) continue;
    if (delimiter === undefined && !looksLikeSecret(value)) continue;

    spans.push({
      type: 'password',
      index: match.index + whole.length - value.length,
      length: value.length,
    });
  }
  return spans;
}

/**
 * IBAN: κωδικός χώρας (2 γράμματα) + 2 ψηφία ελέγχου + 11–30 alphanumeric.
 * Καλύπτει και το ελληνικό `GR` + 2 + 23 και τις υπόλοιπες χώρες, γραμμένο
 * είτε ενιαία είτε σε τετράδες με κενά.
 */
const IBAN_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?:[ ]?[a-z0-9]){11,30}(?![\p{L}\p{N}])`,
  'giu',
);

function findIbans(folded: string): Span[] {
  return [...folded.matchAll(IBAN_PATTERN)].map((match) => ({
    type: 'iban' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/** 13–19 ψηφία με προαιρετικά κενά ή παύλες ανάμεσά τους. */
const CARD_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])\d(?:[ -]?\d){12,18}(?![\p{L}\p{N}])`,
  'gu',
);

/** Luhn checksum — χωρίς αυτό κάθε 16ψήφιος κωδικός παραγγελίας θα σβηνόταν. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function findCards(folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(CARD_PATTERN)) {
    const digits = match[0].replace(/[^0-9]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (!passesLuhn(digits)) continue;
    spans.push({ type: 'card', index: match.index, length: match[0].length });
  }
  return spans;
}

/**
 * ΑΦΜ: **μόνο** με ετικέτα δίπλα (`ΑΦΜ`, `Α.Φ.Μ.`, με ή χωρίς `:`/`=`).
 * Χωρίς context, 9 σκέτα ψηφία είναι πιο συχνά αριθμός παραγγελίας.
 * Η ετικέτα μένει ορατή — σβήνεται μόνο ο αριθμός.
 */
const AFM_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])α\.?φ\.?μ\.?[ \t]*[:=]?[ \t]*(\d{9})(?![\p{L}\p{N}])`,
  'giu',
);

function findAfms(folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(AFM_PATTERN)) {
    const value = match[1];
    if (value === undefined) continue;
    spans.push({
      type: 'afm',
      index: match.index + match[0].length - value.length,
      length: value.length,
    });
  }
  return spans;
}

/** CVV/CVC: 3–4 ψηφία **μόνο** με ετικέτα δίπλα. Σκέτα, είναι οτιδήποτε. */
const CVV_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])cv[vc][ \t]*[:=]?[ \t]*(\d{3,4})(?![\p{L}\p{N}])`,
  'giu',
);

function findCvvs(folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(CVV_PATTERN)) {
    const value = match[1];
    if (value === undefined) continue;
    spans.push({
      type: 'cvv',
      index: match.index + match[0].length - value.length,
      length: value.length,
    });
  }
  return spans;
}

/**
 * Σειρά προτεραιότητας σε επικάλυψη. Ο κωδικός είναι πρώτος γιατί καλύπτει
 * ολόκληρη γραμμή και ό,τι κρύβει είναι ήδη μυστικό· το IBAN προηγείται της
 * κάρτας επειδή περιέχει ακολουθίες ψηφίων που μπορεί να περάσουν το Luhn.
 */
const PRIORITY: readonly RedactionType[] = [
  'password',
  'iban',
  'card',
  'afm',
  'cvv',
];

/** Κρατά, ανά επικαλυπτόμενη ομάδα, μόνο το span με την υψηλότερη προτεραιότητα. */
function resolveOverlaps(spans: Span[]): Span[] {
  const byPriority = [...spans].sort(
    (a, b) =>
      PRIORITY.indexOf(a.type) - PRIORITY.indexOf(b.type) || a.index - b.index,
  );

  const accepted: Span[] = [];
  for (const span of byPriority) {
    const end = span.index + span.length;
    const overlaps = accepted.some(
      (other) => span.index < other.index + other.length && other.index < end,
    );
    if (!overlaps) accepted.push(span);
  }
  return accepted;
}

function applySpans(text: string, spans: Span[]): RedactionResult {
  const ordered = [...spans].sort((a, b) => a.index - b.index);

  let out = '';
  let cursor = 0;
  for (const span of ordered) {
    out += text.slice(cursor, span.index) + PLACEHOLDER;
    cursor = span.index + span.length;
  }
  out += text.slice(cursor);

  return {
    text: out,
    hits: ordered.map(({ type, index, length }) => ({ type, index, length })),
  };
}

/**
 * Αφαιρεί ευαίσθητα δεδομένα πριν το κείμενο φύγει προς το LLM. Το πλήρες
 * κείμενο συνεχίζει να πηγαίνει αυτούσιο στο Desk — μόνο το LLM βλέπει το
 * redacted.
 *
 * Τα `hits` κρατούν **τύπο και θέση, ποτέ την τιμή** (μετρικές +
 * `containsCredentials` → tag, δες D6). Τα `index` αναφέρονται στο **αρχικό**
 * κείμενο, όχι στο redacted: το `[REDACTED]` έχει άλλο μήκος από την τιμή που
 * αντικαθιστά, οπότε θέσεις πάνω στο τελικό κείμενο θα μετατοπίζονταν σε κάθε
 * αντικατάσταση. Επιστρέφονται ταξινομημένα κατά `index`.
 *
 * Καμία από τις δύο εκδοχές του κειμένου δεν λογγάρεται ποτέ.
 */
export function redact(text: string): RedactionResult {
  const folded = fold(text);
  const spans = [
    ...findPasswords(folded),
    ...findIbans(folded),
    ...findCards(folded),
    ...findAfms(folded),
    ...findCvvs(folded),
  ];
  return applySpans(text, resolveOverlaps(spans));
}
