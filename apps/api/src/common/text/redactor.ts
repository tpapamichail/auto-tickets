import { findEntropySecret } from './entropy';
import {
  isGreekMobile,
  isValidAfm,
  isValidAmka,
  isValidGreekIdCard,
  isValidIban,
} from './greek-ids';
import { passesLuhn } from './luhn';
import { findSecrets } from './secret-scanner';

export type RedactionType =
  // στρώση 1α — λέξη-κλειδί δίπλα, όπως από το T04
  | 'password'
  | 'iban'
  | 'card'
  | 'afm'
  | 'cvv'
  // στρώση 1 / 1β — μυστικά χωρίς λέξη-κλειδί (T58) και εντροπία (T57)
  | 'secret'
  | 'key-block'
  | 'entropy'
  // στρώση 2 — ελληνικά αναγνωριστικά με checksum (T57)
  | 'amka'
  | 'idcard'
  | 'phone';

export interface RedactionHit {
  readonly type: RedactionType;
  /** Θέση πάνω στο **κείμενο εισόδου**, ποτέ στο redacted. */
  readonly index: number;
  readonly length: number;
}

/**
 * Γιατί το μήνυμα **δεν** επιτρέπεται να φύγει προς το LLM. Καθένας από αυτούς
 * σημαίνει «δεν στέλνουμε τίποτα», όχι «στέλνουμε λιγότερα».
 */
export type BlockReason =
  | 'PRIVATE_KEY'
  | 'MULTIPLE_SECRETS'
  | 'STRUCTURED_DUMP'
  | 'MOSTLY_SENSITIVE'
  | 'SCAN_ERROR';

/**
 * Discriminated union: ο compiler δεν επιτρέπει να διαβαστεί κείμενο από
 * `blocked` έκβαση, γιατί εκεί το `text` είναι σταθερά `null`.
 *
 * Τα `hits` υπάρχουν **και** στο `blocked`: χρειάζονται για μετρικές και για το
 * tag `contains-credentials` (D6). Ποτέ τιμή σε κανένα πεδίο.
 */
export type RedactionResult =
  | {
      readonly verdict: 'safe';
      readonly text: string;
      readonly hits: readonly RedactionHit[];
    }
  | {
      readonly verdict: 'degraded';
      readonly text: string;
      readonly hits: readonly RedactionHit[];
    }
  | {
      readonly verdict: 'blocked';
      readonly text: null;
      readonly reason: BlockReason;
      readonly hits: readonly RedactionHit[];
    };

/**
 * Ένα placeholder ανά **τύπο και τιμή**: δύο εμφανίσεις του ίδιου IBAN γίνονται
 * και οι δύο `[IBAN_1]`, δύο διαφορετικά γίνονται `[IBAN_1]` και `[IBAN_2]`.
 * Έτσι το μοντέλο βλέπει τι είδους δεδομένο έλειψε και ποιες σβησμένες τιμές
 * είναι η ίδια — πληροφορία που το σκέτο `[REDACTED]` έσβηνε.
 *
 * Τα τέσσερα «μυστικά» μοιράζονται επίτηδες το `SECRET`: η διάκριση
 * «entropy» έναντι «password» δεν προσθέτει κανένα σήμα ταξινόμησης, και το
 * `[ENTROPY_1]` είναι χειρότερο σήμα από το `[SECRET_1]`.
 */
const PLACEHOLDER_PREFIX: Readonly<Record<RedactionType, string>> = {
  password: 'SECRET',
  secret: 'SECRET',
  entropy: 'SECRET',
  'key-block': 'SECRET',
  iban: 'IBAN',
  card: 'CARD',
  cvv: 'CVV',
  afm: 'AFM',
  amka: 'AMKA',
  idcard: 'IDCARD',
  phone: 'PHONE',
};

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
 *
 * **ΠΡΟΣΟΧΗ — το folded κείμενο δίνεται μόνο σε patterns που ψάχνουν
 * ελληνική λέξη-κλειδί ή ετικέτα**: `PASSWORD_PATTERN`, `AFM_PATTERN`,
 * `IBAN_PATTERN`, `CVV_PATTERN` και τις λέξεις-κλειδιά της ταυτότητας. Όλα τα
 * predicates των T57/T58 (`GREEK_ID_CARD_PATTERN`, `normalizeHomoglyphs`,
 * `AKIA`/`ASIA`/`eyJ`/`ghp_` του `secret-scanner.ts`) είναι **case-sensitive
 * κεφαλαία** — με folded κείμενο θα επέστρεφαν σιωπηλά `false` / κανένα span,
 * δηλαδή καμία λογοκρισία χωρίς κανένα σφάλμα. Δουλεύουν πάντα στο **αρχικό**
 * κείμενο. Τα δύο κείμενα έχουν ίδιο μήκος, άρα οι θέσεις είναι κοινές.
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

interface Range {
  readonly index: number;
  readonly length: number;
}

function overlaps(a: Range, b: Range): boolean {
  return a.index < b.index + b.length && b.index < a.index + a.length;
}

/* ────────────────────────── στρώση 1: μυστικά (T58) ────────────────────── */

/** Το `findSecrets()` δουλεύει στο **αρχικό** κείμενο — δες `fold()`. */
function findSecretBlocks(text: string): Span[] {
  return findSecrets(text).map((span) => ({
    type: span.kind,
    index: span.index,
    length: span.length,
  }));
}

/* ───────────────────── στρώση 1α: κωδικοί με λέξη-κλειδί ───────────────── */

/**
 * Οι λέξεις-κλειδιά είναι γραμμένες **folded** (πεζά, χωρίς τόνους) γιατί
 * εφαρμόζονται πάνω στο folded κείμενο. Οι ελληνικές δέχονται λίγες καταλήξεις
 * (`κωδικός`, `κωδικό`, `κωδικού`, `συνθηματικό`…) με φραγμένο μήκος, ώστε το
 * μοτίβο να μη «γλιστράει» σε άσχετη λέξη.
 *
 * **`κωδικο…` και όχι `κωδικ[οα]…` (T61 §3α).** Το `fold()` αφαιρεί τον τόνο,
 * άρα το `κωδικός` (password) και το `κώδικας` (code) διακρίνονται **μόνο** στην
 * κατάληξη. Το `κωδικός` κλίνεται αποκλειστικά σε `-ός/-ού/-ό/-οί/-ούς` — καμία
 * πτώση του δεν αρχίζει από `κωδικα-` — ενώ το `κώδικας` δίνει `κώδικα(ς)` και
 * `κώδικες`. Άρα το `κωδικο` κρατά **κάθε** μορφή που έπιανε και το προηγούμενο
 * μοτίβο και χάνει μόνο τη λέξη «κώδικα», που σβήνει ό,τι ακολουθεί χωρίς λόγο
 * — ακόμη και τον δικό μας marker `[… 33 γραμμές log/κώδικα παραλείφθηκαν]`.
 * Το `συνθηματικ[οα]` μένει ως έχει: το `συνθηματικά` (πληθυντικός) **είναι**
 * μορφή του ίδιου ουσιαστικού.
 */
const PASSWORD_KEYWORD = String.raw`(?:passwords?|passwd|pwd|pass|κωδικο\p{L}{0,2}|συνθηματικ[οα]\p{L}{0,2})`;

/**
 * **Κλειστή και ρητή** λίστα συνδετικών ακολουθιών ανάμεσα στη λέξη-κλειδί και
 * την τιμή, για κωδικό σε τρέχοντα λόγο: «ο κωδικός **μου είναι** hunter2»
 * (T61 §2). Γραμμένες folded, όπως όλες οι ελληνικές λέξεις-κλειδιά.
 *
 * Δεν είναι `\p{L}+{0,3}` επίτηδες: ένα ανοιχτό μοτίβο θα κατάπινε μισή πρόταση
 * και θα στερούσε context από το LLM. Η ακολουθία `μου[ \t]+ειναι` μπαίνει
 * **πρώτη** — η εναλλαγή είναι διατεταγμένη, και με το `μου` πρώτο η τιμή θα
 * γινόταν η λέξη «ειναι».
 *
 * Το αγγλικό «my … is» καλύπτεται από το `is`: το `my` προηγείται της
 * λέξης-κλειδιού («my cPanel password is …»), άρα βρίσκεται έξω από το match.
 */
const PASSWORD_CONNECTIVE = String.raw`(?:μου[ \t]+ειναι|ειναι|μου|is)`;

/**
 * Λέξη-κλειδί κωδικού και η τιμή της, σε **τρεις διατεταγμένους** κλάδους:
 *
 * 1. **Με διαχωριστικό** `:`/`=` — η τιμή είναι ό,τι ακολουθεί ως το τέλος
 *    γραμμής. Ανάμεσα στη λέξη-κλειδί και το `:` χωρούν ως δύο ακόμη λέξεις
 *    («ο κωδικός **του panel**: …»), ώστε να μην καταπίνεται μια πρόταση σαν
 *    «ο κωδικός σας θα σταλεί στο email: …», όπου το `:` απέχει πολύ.
 * 2. **Με συνδετική ακολουθία** — η τιμή είναι **μία** λέξη και κρίνεται από
 *    την αυστηρότερη `looksLikeSecretAfterConnective()` (T62), όχι την
 *    `looksLikeSecret()` των άλλων δύο κλάδων — το συνδετικό είναι το πιο
 *    αδύναμο σήμα από τα τρία. Ο κλάδος δοκιμάζεται **μετά** τον πρώτο, ώστε
 *    ένα «ο κωδικός μου είναι: hunter2» να πάρει τον κλάδο του διαχωριστικού
 *    και να μη λογοκριθεί η λέξη «είναι:» ως τιμή.
 * 3. **Χωρίς τίποτα** — η συμπεριφορά του T04: ό,τι ακολουθεί ως το τέλος
 *    γραμμής, που περνά μόνο αν είναι μία μόνο λέξη (δες `looksLikeSecret`).
 *
 * Τα lookaround φράγματα κρατούν το match σε ολόκληρη λέξη. Μία μόνο εναλλαγή
 * ανά θέση, άρα ποτέ δύο spans για την ίδια λέξη-κλειδί.
 */
const PASSWORD_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${PASSWORD_KEYWORD}(?![\p{L}\p{N}])` +
    String.raw`(?:(?:(?:[ \t]+\p{L}+){0,2}[ \t]*([:=]))[ \t]*(\S[^\n\r]*)` +
    String.raw`|[ \t]+${PASSWORD_CONNECTIVE}[ \t]+(\S+)` +
    String.raw`|[ \t]*(\S[^\n\r]*))`,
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

/**
 * T62 — predicate **αυστηρότερο** από `looksLikeSecret`, μόνο για τον κλάδο
 * του συνδετικού («ο κωδικός **μου είναι** …»). Δεν ισχύει εκεί το σκέλος
 * «≥10 χαρακτήρες»: ένας πραγματικός κωδικός σχεδόν πάντα έχει ψηφίο ή
 * σύμβολο — το επιβάλλουν τα ίδια τα panel (cPanel, Plesk, WordPress). Μια
 * ελληνική λέξη σε τρέχοντα λόγο («λανθασμένος», «ξεχασμένος») δεν έχει ούτε
 * το ένα ούτε το άλλο, απλώς είναι μεγάλη.
 *
 * Ξεχωριστό predicate και όχι flag πάνω στην `looksLikeSecret`: οι άλλοι δύο
 * κλάδοι (διαχωριστικός, σκέτος) έχουν ισχυρότερο σήμα από το συνδετικό και
 * **δεν** αλλάζουν — δύο ονόματα που λένε τι κάνουν διαβάζονται καλύτερα από
 * ένα με σημαία.
 *
 * Η στίξη τέλους πρότασης **κολλητή στο τέλος** της τιμής (π.χ. το κόμμα σε
 * «λανθασμένος,» — ο κλάδος συλλαμβάνει `\S+`, άρα την καταπίνει) δεν μετράει
 * ως «σύμβολο»: αλλιώς θα περνούσε ακριβώς το over-redaction που διορθώνει
 * αυτό το task. Ψηφίο σε οποιαδήποτε θέση παραμένει αρκετό από μόνο του.
 *
 * **T80 — η εξαίρεση του mixed case.** Το trim παραπάνω μηδένιζε το **μοναδικό**
 * σύμβολο ενός κωδικού που τέλειωνε σε στίξη: το `MyPassword!` φαινόταν αμιγώς
 * αλφαβητικό και ξέφευγε, ενώ το `Sunshine#` σβηνόταν κανονικά. Το trim δεν
 * καταργείται (χωρίς αυτό επιστρέφει το over-redaction), αλλά δεν είναι πια
 * τελεσίδικο: αν η τιμή είχε σύμβολο **πριν** το trim και δείχνει κωδικός για
 * **ανεξάρτητο** λόγο — mixed case — γίνεται δεκτή. Το mixed case είναι το
 * σήμα που δεν το έχει καμία λέξη τρέχοντος λόγου («λάθος!», «ΛΑΘΟΣ!»,
 * «λανθασμένος,»), και είναι αυτό που επιτρέπει να κρατηθεί το trim χωρίς να
 * χάνεται ο κωδικός.
 *
 * Το `original` είναι η **αυτούσια** τιμή του κειμένου εισόδου: το `value`
 * έρχεται από το folded κείμενο, δηλαδή πεζοποιημένο, όπου το mixed case έχει
 * ήδη χαθεί (δες `fold()`). Κάθε άλλο σκέλος κρίνει το `value`, όπως πριν.
 */
function looksLikeSecretAfterConnective(
  value: string,
  original: string,
): boolean {
  if (/\s/.test(value)) return false;
  if (value.length < 4) return false;
  if (/[\p{N}]/u.test(value)) return true;
  const withoutTrailingPunctuation = value.replace(/[.,;:!?…»)\]]+$/u, '');
  if (/[^\p{L}\p{N}]/u.test(withoutTrailingPunctuation)) return true;
  return /[^\p{L}\p{N}]/u.test(value) && hasMixedCase(original);
}

/**
 * Κεφαλαίο γράμμα **μετά** τον πρώτο χαρακτήρα **και** πεζό γράμμα κάπου μέσα.
 * Χρειάζονται **και τα δύο** σκέλη: μόνο το πρώτο θα δεχόταν το «ΛΑΘΟΣ!» (όλα
 * κεφαλαία), μόνο το δεύτερο το «λάθος!». Το κεφαλαίο της αρχής δεν μετράει —
 * είναι απλώς αρχή πρότασης ή κύριο όνομα («Λάθος!»).
 *
 * `\p{Lu}`/`\p{Ll}` με `u` και όχι `A-Z`: το κείμενο είναι ελληνικό και ο
 * έλεγχος πρέπει να δουλεύει και στα δύο αλφάβητα.
 */
function hasMixedCase(value: string): boolean {
  const [, ...rest] = [...value];
  return /\p{Lu}/u.test(rest.join('')) && /\p{Ll}/u.test(value);
}

/** Το `folded` δίνει τα matches, το `text` την αυτούσια τιμή — δες `fold()`. */
function findPasswords(text: string, folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(PASSWORD_PATTERN)) {
    const [whole, delimiter, delimited, connected, bare] = match;
    // Ένας μόνο κλάδος ταιριάζει ανά match — δες `PASSWORD_PATTERN`.
    const value = delimiter === undefined ? (connected ?? bare) : delimited;
    if (value === undefined) continue;
    const index = match.index + whole.length - value.length;
    if (connected !== undefined) {
      const original = text.slice(index, index + value.length);
      if (!looksLikeSecretAfterConnective(connected, original)) continue;
    } else if (delimiter === undefined && !looksLikeSecret(value)) continue;

    spans.push({ type: 'password', index, length: value.length });
  }
  return spans;
}

/* ─────────────────────────── στρώση 1β: εντροπία ───────────────────────── */

/**
 * Tokenize σε whitespace πάνω στο **αρχικό** κείμενο και ρώτα το
 * `findEntropySecret()` του T57 ανά token. Είναι το πιο αδύναμο σήμα της
 * στοίβας — γι' αυτό είναι τελευταίο στο `PRIORITY` και γι' αυτό **δεν**
 * μετράει στο `MULTIPLE_SECRETS` (T61 §1α).
 *
 * Το span έρχεται από το `entropy.ts` και μπορεί να είναι **στενότερο** από το
 * token: η περιβάλλουσα στίξη δεν ανήκει στο μυστικό (T61 §3β). Το `offset`
 * είναι σχετικό με το token, το `index` του hit πάντα πάνω στο κείμενο εισόδου.
 */
function findEntropyTokens(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(/\S+/gu)) {
    const found = findEntropySecret(match[0]);
    if (found === null) continue;
    spans.push({
      type: 'entropy',
      index: match.index + found.offset,
      length: found.length,
    });
  }
  return spans;
}

/* ──────────────── στρώση 2: αναγνωριστικά με checksum (T57) ────────────── */

/**
 * IBAN: κωδικός χώρας (2 γράμματα) + 2 ψηφία ελέγχου + 11–30 alphanumeric.
 * Το pattern είναι πλέον **υποψήφιο** — περνά μόνο αν το `isValidIban()` του
 * T57 επικυρώσει το mod-97. Σφίξιμο, όχι χαλάρωση: πριν σβηνόταν οτιδήποτε
 * έμοιαζε με IBAN.
 */
const IBAN_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?:[ ]?[a-z0-9]){11,30}(?![\p{L}\p{N}])`,
  'giu',
);

/** 2 γράμματα + 2 ψηφία ελέγχου + 11 alphanumeric — το ελάχιστο κατά ISO 13616. */
const IBAN_MIN_LENGTH = 15;

/**
 * Το `{11,30}` του pattern είναι greedy και σε αγγλικό κείμενο καταπίνει και
 * την επόμενη λέξη (`DE89… thanks`). Χωρίς αυτό το κόψιμο, το `isValidIban()`
 * θα απέρριπτε το διογκωμένο candidate και το IBAN θα **έμενε ακέραιο** στο
 * κείμενο — σιωπηλή αστοχία λογοκρισίας. Κρατάμε το **μακρύτερο** πρόθεμα που
 * περνά το checksum.
 */
function validIbanLength(candidate: string): number {
  for (let length = candidate.length; length >= IBAN_MIN_LENGTH; length -= 1) {
    if (/\s/.test(candidate.charAt(length - 1))) continue;
    if (isValidIban(candidate.slice(0, length))) return length;
  }
  return 0;
}

function findIbans(text: string, folded: string): Span[] {
  const spans: Span[] = [];
  for (const match of folded.matchAll(IBAN_PATTERN)) {
    const candidate = text.slice(match.index, match.index + match[0].length);
    const length = validIbanLength(candidate);
    if (length === 0) continue;
    spans.push({ type: 'iban', index: match.index, length });
  }
  return spans;
}

/** 13–19 ψηφία με προαιρετικά κενά ή παύλες ανάμεσά τους. */
const CARD_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])\d(?:[ -]?\d){12,18}(?![\p{L}\p{N}])`,
  'gu',
);

/** Το Luhn έρχεται από το `luhn.ts` (T57) — κανένα τοπικό αντίγραφο. */
function findCards(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(CARD_PATTERN)) {
    const digits = match[0].replace(/[^0-9]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (!passesLuhn(digits)) continue;
    spans.push({ type: 'card', index: match.index, length: match[0].length });
  }
  return spans;
}

/**
 * ΑΦΜ με ετικέτα δίπλα (`ΑΦΜ`, `Α.Φ.Μ.`, με ή χωρίς `:`/`=`). Η ετικέτα μένει
 * ορατή — σβήνεται μόνο ο αριθμός. Το μονοπάτι της ετικέτας μένει
 * **αμετάβλητο** και δεν ρωτά checksum: ένα ΑΦΜ που ο πελάτης έγραψε λάθος
 * είναι εξίσου προσωπικό δεδομένο.
 */
const AFM_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])α\.?φ\.?μ\.?[ \t]*[:=]?[ \t]*(\d{9})(?![\p{L}\p{N}])`,
  'giu',
);

/** Σκέτη 9άδα ψηφίων — με checksum δεν χρειάζεται πια context. */
const BARE_NINE_DIGITS = new RegExp(
  String.raw`(?<![\p{L}\p{N}])\d{9}(?![\p{L}\p{N}])`,
  'gu',
);

function findAfms(text: string, folded: string): Span[] {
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
  for (const match of text.matchAll(BARE_NINE_DIGITS)) {
    if (!isValidAfm(match[0])) continue;
    spans.push({ type: 'afm', index: match.index, length: match[0].length });
  }
  return spans;
}

/** Σκέτη 11άδα ψηφίων που περνά ημερομηνία + Luhn (`isValidAmka`). */
const BARE_ELEVEN_DIGITS = new RegExp(
  String.raw`(?<![\p{L}\p{N}])\d{11}(?![\p{L}\p{N}])`,
  'gu',
);

function findAmkas(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(BARE_ELEVEN_DIGITS)) {
    if (!isValidAmka(match[0])) continue;
    spans.push({ type: 'amka', index: match.index, length: match[0].length });
  }
  return spans;
}

/**
 * Ταυτότητα: το **μόνο** αναγνωριστικό χωρίς checksum, οπότε απαιτεί
 * λέξη-κλειδί δίπλα — ακριβώς όπως το CVV. Το candidate δέχεται και λατινικά
 * κεφαλαία, γιατί το `isValidGreekIdCard()` περνά το candidate από
 * `normalizeHomoglyphs`. **Κεφαλαία, στο αρχικό κείμενο** — folded δεν
 * ταιριάζει ποτέ.
 */
const ID_CARD_CANDIDATE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[Α-ΩA-Z]{1,2}[ -]?\d{6}(?![\p{L}\p{N}])`,
  'gu',
);

/** Οι λέξεις-κλειδιά ψάχνονται **folded** (`ΑΔΤ` και `αδτ`, `ταυτότητα` και `ΤΑΥΤΟΤΗΤΑ`). */
const ID_CARD_KEYWORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:ταυτοτητ\p{L}{0,2}|αστυνομικ\p{L}{0,3}|α\.?δ\.?τ\.?)`,
  'gu',
);

/**
 * Πόσο κοντά πρέπει να είναι η λέξη-κλειδί. 40 χαρακτήρες καλύπτουν
 * «η αστυνομική μου ταυτότητα είναι ΑΒ123456» και «ΑΒ123456 (ταυτότητα)»,
 * χωρίς να ενώνει δύο άσχετες προτάσεις.
 */
const ID_CARD_CONTEXT_WINDOW = 40;

function findIdCards(text: string, folded: string): Span[] {
  const keywords = [...folded.matchAll(ID_CARD_KEYWORD)].map((match) => ({
    index: match.index,
    length: match[0].length,
  }));
  if (keywords.length === 0) return [];

  const spans: Span[] = [];
  for (const match of text.matchAll(ID_CARD_CANDIDATE)) {
    if (!isValidGreekIdCard(match[0])) continue;

    const start = match.index - ID_CARD_CONTEXT_WINDOW;
    const end = match.index + match[0].length + ID_CARD_CONTEXT_WINDOW;
    const hasContext = keywords.some(
      (keyword) =>
        keyword.index + keyword.length > start && keyword.index < end,
    );
    if (!hasContext) continue;

    spans.push({ type: 'idcard', index: match.index, length: match[0].length });
  }
  return spans;
}

/**
 * Candidate κινητού: **οποιοδήποτε** διεθνές πρόθεμα + δεκαψήφιο που ξεκινά από
 * `6`. Ρητά ευρύτερο από το `isGreekMobile()` του T57, ώστε το predicate —όχι το
 * regex— να κρίνει: ένα `+49 69…` δεν είναι ελληνικό κινητό, ούτε ένα `68…`.
 */
const MOBILE_CANDIDATE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?:\+|00)\d{1,3}[ ]?)?6\d{9}(?![\p{L}\p{N}])`,
  'gu',
);

function findMobiles(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(MOBILE_CANDIDATE)) {
    if (!isGreekMobile(match[0])) continue;
    spans.push({ type: 'phone', index: match.index, length: match[0].length });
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

/* ───────────────────────────── επικαλύψεις ─────────────────────────────── */

/**
 * Σειρά προτεραιότητας σε επικάλυψη.
 *
 * `key-block` πρώτο: είναι το μεγαλύτερο και το πιο επικίνδυνο span.
 * `password` **πριν** το `secret`: το `INI_PASSWORD_PATTERN` του
 * `secret-scanner.ts` (`^[ \t]*pass(?:word)?[ \t]*=`) επικαλύπτεται με το
 * `PASSWORD_PATTERN` εδώ, αλλά σβήνει **ένα token** ενώ το 1α σβήνει μέχρι το
 * τέλος γραμμής — θέλουμε να επιβιώνει το μεγαλύτερο span.
 * Το IBAN προηγείται της κάρτας επειδή περιέχει ακολουθίες ψηφίων που μπορεί
 * να περάσουν το Luhn. Το `entropy` είναι **τελευταίο**: πιο αδύναμο σήμα, δεν
 * επιτρέπεται να κλέψει span από hit με checksum.
 */
const PRIORITY: readonly RedactionType[] = [
  'key-block',
  'password',
  'secret',
  'iban',
  'card',
  'afm',
  'amka',
  'idcard',
  'phone',
  'cvv',
  'entropy',
];

/**
 * Κρατά, ανά επικαλυπτόμενη ομάδα, μόνο το span με την υψηλότερη
 * προτεραιότητα. Το span που πετιέται είναι **πάντα** καλυμμένο από άλλο span
 * που έγινε δεκτό — δεν μένει ποτέ ακάλυπτο κείμενο.
 *
 * **Δεν υπάρχει placeholder guard εδώ (D26).** Υπήρχε ένας που πετούσε κάθε
 * span το οποίο ακουμπούσε σε κείμενο που «έμοιαζε ήδη λογοκριμένο»
 * (`[SECRET_1]`, `[IBAN_1]`, …). Επειδή το κείμενο εισόδου το γράφει ο
 * αποστολέας, ένα πληκτρολογημένο `[SECRET_1]` απενεργοποιούσε τη λογοκρισία
 * και το fail-closed δέντρο. Κανένα security control δεν παίρνει την
 * παράμετρό του από το κείμενο που ελέγχει.
 */
function resolveOverlaps(spans: Span[]): Span[] {
  const byPriority = [...spans].sort(
    (a, b) =>
      PRIORITY.indexOf(a.type) - PRIORITY.indexOf(b.type) || a.index - b.index,
  );

  const accepted: Span[] = [];
  for (const span of byPriority) {
    if (accepted.some((other) => overlaps(span, other))) continue;
    accepted.push(span);
  }
  return accepted;
}

/* ──────────────────────── το δέντρο fail-closed ────────────────────────── */

/**
 * Οι σταθερές μένουν **σταθερές στον κώδικα**, εκτός Mongo: ένα
 * `blockRedactionRatio: 0.99` από το UI είναι ακριβώς η τρύπα που κλείνει αυτό
 * το module.
 */

/** Τρία **διακριτά** μυστικά σε ένα email δεν είναι αίτημα υποστήριξης· είναι διαρροή. */
const BLOCK_DISTINCT_SECRETS = 3;

/** Πάνω από 30% λογοκριμένο κείμενο δεν αφήνει αρκετό context για ταξινόμηση. */
const BLOCK_SENSITIVE_RATIO = 0.3;

/**
 * Κάτω από 150 λογοκριμένους χαρακτήρες το ποσοστό δεν λέει τίποτα: σε ένα
 * σύντομο «ο λογαριασμός μου είναι GR…» ένα μόνο νόμιμο IBAN φτάνει το 60% και
 * θα μπλόκαρε κάθε τέτοιο email. Το κατώφλι του ποσοστού κυνηγά **όγκο**
 * (dump), και οι στοχευμένοι λόγοι (`PRIVATE_KEY`, `MULTIPLE_SECRETS`,
 * `STRUCTURED_DUMP`) χτυπούν ανεξάρτητα από μήκος.
 */
const MIN_SENSITIVE_CHARS = 150;

/** Πάνω από 2KB συνεχόμενο base64 είναι συνημμένο μέσα στο σώμα, όχι κείμενο. */
const BASE64_BLOB_MAX_CHARS = 2048;

/** Γραμμή αμιγώς base64 μετράει στο blob μόνο από αυτό το μήκος και πάνω. */
const BASE64_LINE_MIN_CHARS = 40;

const CSV_MIN_COLUMNS = 5;
const CSV_MIN_LINES = 10;

const SQL_DUMP_PATTERN = /INSERT\s+INTO|CREATE\s+TABLE|--\s*MySQL\s+dump/i;
const BASE64_LINE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_RUN_PATTERN = new RegExp(
  String.raw`[A-Za-z0-9+/]{${BASE64_BLOB_MAX_CHARS + 1},}`,
);

/**
 * Οι τύποι που μετρούν ως «μυστικό» στο `MULTIPLE_SECRETS`.
 *
 * **Το `entropy` δεν είναι εδώ (T61 §1α)** — και είναι αρχή, όχι βολή: μια
 * απόφαση **αποκλεισμού** δεν στηρίζεται στο πιο αδύναμο heuristic που έχουμε.
 * Το entropy είναι εικασία πάνω σε κατανομή χαρακτήρων· το `sk-ant-…` και το
 * `define('DB_PASSWORD',…)` είναι βεβαιότητες. Τα entropy hits **συνεχίζουν να
 * λογοκρίνονται κανονικά** (στρώση 1β) — απλώς δεν στέλνουν από μόνα τους ένα
 * αθώο stack trace σε ανθρώπινο review.
 *
 * Τα `PRIVATE_KEY` και `STRUCTURED_DUMP` δεν εξαρτώνται από αυτή τη λίστα: ένα
 * key block και ένα SQL dump μπλοκάρουν όπως πριν, σε οποιοδήποτε μήκος.
 */
const SECRET_TYPES: readonly RedactionType[] = ['password', 'secret'];

function distinctSecretCount(text: string, spans: readonly Span[]): number {
  const values = new Set<string>();
  for (const span of spans) {
    if (!SECRET_TYPES.includes(span.type)) continue;
    values.add(text.slice(span.index, span.index + span.length));
  }
  return values.size;
}

function hasLargeBase64Blob(text: string): boolean {
  if (BASE64_RUN_PATTERN.test(text)) return true;

  let run = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (
      trimmed.length >= BASE64_LINE_MIN_CHARS &&
      BASE64_LINE_PATTERN.test(trimmed)
    ) {
      run += trimmed.length;
      if (run > BASE64_BLOB_MAX_CHARS) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function isCsvDump(text: string): boolean {
  let rows = 0;
  for (const line of text.split('\n')) {
    if (line.split(',').length >= CSV_MIN_COLUMNS) rows += 1;
  }
  return rows >= CSV_MIN_LINES;
}

/** SQL dump, CSV export ή base64 συνημμένο — δεδομένα, όχι αίτημα πελάτη. */
function isStructuredDump(text: string): boolean {
  return (
    SQL_DUMP_PATTERN.test(text) || isCsvDump(text) || hasLargeBase64Blob(text)
  );
}

/**
 * Το ποσοστό υπολογίζεται πάνω στο **κείμενο εισόδου**, πριν την αντικατάσταση:
 * τα placeholders έχουν άλλο μήκος και θα νόθευαν το κλάσμα.
 */
function isMostlySensitive(text: string, spans: readonly Span[]): boolean {
  const sensitive = spans.reduce((sum, span) => sum + span.length, 0);
  // Ο έλεγχος του απόλυτου μεγέθους είναι πρώτος και εγγυάται ότι το
  // `text.length` είναι τουλάχιστον `MIN_SENSITIVE_CHARS` — καμία διαίρεση με 0.
  if (sensitive < MIN_SENSITIVE_CHARS) return false;
  return sensitive / text.length > BLOCK_SENSITIVE_RATIO;
}

/**
 * Το δέντρο απόφασης, με **αυτή** τη σειρά. Το `SCAN_ERROR` δεν είναι εδώ:
 * προηγείται όλων, στο `try/catch` του `redact()`.
 */
function blockReasonFor(
  text: string,
  spans: readonly Span[],
): BlockReason | null {
  if (spans.some((span) => span.type === 'key-block')) return 'PRIVATE_KEY';
  if (distinctSecretCount(text, spans) >= BLOCK_DISTINCT_SECRETS) {
    return 'MULTIPLE_SECRETS';
  }
  if (isStructuredDump(text)) return 'STRUCTURED_DUMP';
  if (isMostlySensitive(text, spans)) return 'MOSTLY_SENSITIVE';
  return null;
}

/* ───────────────────────── αντικατάσταση τιμών ─────────────────────────── */

interface AppliedSpans {
  readonly text: string;
  readonly hits: readonly RedactionHit[];
}

function applySpans(text: string, spans: readonly Span[]): AppliedSpans {
  const ordered = [...spans].sort((a, b) => a.index - b.index);

  /**
   * Χάρτης «τύπος + τιμή» → placeholder, ώστε η **ίδια τιμή** να παίρνει το
   * ίδιο νούμερο μέσα στο ίδιο έγγραφο.
   *
   * **Είναι τοπικός και πεθαίνει με το `return`.** Δεν επιστρέφεται, δεν
   * αποθηκεύεται, δεν λογγάρεται, δεν μπαίνει σε κανένα πεδίο του
   * `RedactionResult`. Δεν υπάρχει vault και δεν υπάρχει `rehydrate`: το LLM
   * παράγει structured schema, όχι κείμενο ticket, και το πλήρες κείμενο πάει
   * ήδη στο Desk μέσω `ctx.bodyText`. Ένα `rehydrate` μετά τον `sanitizer.ts`
   * θα ξανάβαζε μυστικά σε πεδίο που γράφεται σε εξωτερικό API, με βάση output
   * που ο `sanitizer.ts` θεωρεί ρητά untrusted και υπαγορεύσιμο από εχθρικό
   * email.
   */
  const assigned = new Map<string, string>();
  const counters = new Map<string, number>();

  let out = '';
  let cursor = 0;
  for (const span of ordered) {
    const prefix = PLACEHOLDER_PREFIX[span.type];
    const value = text.slice(span.index, span.index + span.length);
    const key = `${prefix}\u0000${value}`;

    let placeholder = assigned.get(key);
    if (placeholder === undefined) {
      const next = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, next);
      placeholder = `[${prefix}_${next}]`;
      assigned.set(key, placeholder);
    }

    out += text.slice(cursor, span.index) + placeholder;
    cursor = span.index + span.length;
  }
  out += text.slice(cursor);

  return {
    text: out,
    hits: ordered.map(({ type, index, length }) => ({ type, index, length })),
  };
}

/* ──────────────────────────────── είσοδος ─────────────────────────────── */

function scan(text: string): RedactionResult {
  const folded = fold(text);

  const spans = [
    ...findSecretBlocks(text), // στρώση 1  — T58
    ...findPasswords(text, folded), // στρώση 1α — T04/T61/T62/T80
    ...findEntropyTokens(text), // στρώση 1β — T57 entropy
    ...findIbans(text, folded), // στρώση 2  — T57 checksums
    ...findCards(text),
    ...findAfms(text, folded),
    ...findAmkas(text),
    ...findIdCards(text, folded),
    ...findMobiles(text),
    ...findCvvs(folded),
  ];

  const resolved = resolveOverlaps(spans);
  const applied = applySpans(text, resolved);
  const reason = blockReasonFor(text, resolved);

  if (reason !== null) {
    return { verdict: 'blocked', text: null, reason, hits: applied.hits };
  }

  return {
    verdict: applied.hits.length > 0 ? 'degraded' : 'safe',
    text: applied.text,
    hits: applied.hits,
  };
}

/**
 * Αφαιρεί ευαίσθητα δεδομένα πριν το κείμενο φύγει προς το LLM. Το πλήρες
 * κείμενο συνεχίζει να πηγαίνει αυτούσιο στο Desk — μόνο το LLM βλέπει το
 * redacted.
 *
 * **Fail-closed.** Καμία διαδρομή δεν επιστρέφει το κείμενο εισόδου: σε
 * `blocked` το `text` είναι `null`, και σε οποιαδήποτε εξαίρεση μέσα στο
 * scanning το αποτέλεσμα είναι `blocked / SCAN_ERROR`. Δεν υπάρχει «στείλε το
 * ως έχει».
 *
 * Τα `hits` κρατούν **τύπο και θέση, ποτέ την τιμή** (μετρικές +
 * `containsCredentials` → tag, δες D6). Τα `index` αναφέρονται στο **αρχικό**
 * κείμενο, όχι στο redacted: τα placeholders έχουν άλλο μήκος από τις τιμές
 * που αντικαθιστούν, οπότε θέσεις πάνω στο τελικό κείμενο θα μετατοπίζονταν σε
 * κάθε αντικατάσταση. Επιστρέφονται ταξινομημένα κατά `index`.
 *
 * Καμία εκδοχή του κειμένου —και κανένα σφάλμα που μπορεί να την κουβαλά— δεν
 * λογγάρεται ποτέ.
 */
export function redact(text: string): RedactionResult {
  try {
    return scan(text);
  } catch {
    // Το σφάλμα δεν λογγάρεται και δεν προωθείται: το μήνυμά του μπορεί να
    // περιέχει το ίδιο το κείμενο. Δεν ξέρουμε τι έμεινε μέσα, άρα δεν
    // στέλνουμε τίποτα.
    return { verdict: 'blocked', text: null, reason: 'SCAN_ERROR', hits: [] };
  }
}
