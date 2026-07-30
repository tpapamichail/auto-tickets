import { normalize } from './normalizer';
import { redact } from './redactor';
import type { BlockReason, RedactionResult, RedactionType } from './redactor';

/**
 * Το **πραγματικό** acceptance του redaction (T60).
 *
 * Τα spec αρχείων μονάδας (T57–T59) αποδεικνύουν ότι κάθε pattern δουλεύει.
 * Δεν αποδεικνύουν ότι ένα **αληθινό email** καταλήγει ασφαλές: ένα μήνυμα με
 * forwards, signature, stack trace και ένα ΑΦΜ περνά από όλες τις στρώσεις
 * μαζί, με σειρά που κανένα unit test δεν ασκεί.
 *
 * Γι' αυτό εδώ τρέχει η **ίδια αλυσίδα με την παραγωγή** (δες
 * `normalize.stage.ts`):
 *
 *   `normalize(rawContent, maxContentChars)` → `redact(text)` για το σώμα
 *   `redact(subject)` ξεχωριστά για το θέμα
 *
 * Ο κανόνας που κάνει τα fixtures να αξίζουν είναι στο
 * `describe('κανόνες που ισχύουν για ΚΑΘΕ fixture')`: για κάθε fixture
 * κρατάμε λίστα των συνθετικών μυστικών του και απαιτούμε ότι **καμία** από
 * αυτές τις τιμές δεν εμφανίζεται σε **κανένα** πεδίο του αποτελέσματος. Αυτό
 * πιάνει ό,τι ξεχάσαμε — σε αντίθεση με ένα `toBe(...)` που ελέγχει μόνο ό,τι
 * προβλέψαμε.
 *
 * **Καμία τιμή δεν είναι αληθινή.** Όλα τα αναγνωριστικά είναι κατασκευασμένα
 * και τα checksums υπολογισμένα (δες τα σχόλια ανά σταθερά), γιατί ένα ΑΦΜ που
 * αποτυγχάνει στο checksum δεν αποδεικνύει τίποτα για τη στρώση 2.
 */

/** Η προεπιλογή του `SETTINGS_DEFAULTS.maxContentChars` (D17). */
const MAX_CONTENT_CHARS = 6000;

/* ─────────────────── συνθετικές τιμές με έγκυρο checksum ────────────────── */

/**
 * ΑΦΜ: βάρη 2^8…2^1 στα πρώτα 8 ψηφία, `(sum % 11) % 10 === lastDigit`.
 * `09876543` → sum 1698, 1698 % 11 = 0, ψηφίο ελέγχου **0**.
 */
const AFM = '098765430';

/**
 * IBAN GR, 27 χαρακτήρες: `GR` + ψηφία ελέγχου + 23 ψηφία BBAN
 * (`011` τράπεζα, `0125` κατάστημα, 16 ψηφία λογαριασμός). Τα ψηφία ελέγχου
 * βγαίνουν από `98 - mod97(BBAN + 'GR00')` → **05**.
 */
const IBAN = 'GR0501101250000000098765432';

/** Δεύτερο IBAN, ίδιος υπολογισμός σε BBAN `01711450000000112233445` → **86**. */
const IBAN_FORWARDED = 'GR8601711450000000112233445';

/**
 * 9ψήφιος αριθμός τιμολογίου. **Αποτυγχάνει** στο checksum του ΑΦΜ
 * (sum 2^8·2+…= 2334, 2334 % 11 = 2, ψηφίο ελέγχου θα ήταν 2, όχι 1) — άρα
 * δεν επιτρέπεται να σβηστεί.
 */
const INVOICE_NUMBER = '202400871';

/** Ταυτότητα με **λατινικά ομόγραφα**: `AB 123456` → `ΑΒ 123456` (T57). */
const ID_CARD_LATIN = 'AB 123456';

/** Ελληνικό κινητό — σχήμα `69` + 8 ψηφία, χωρίς checksum. */
const MOBILE = '6944123456';

/** UUID v4 σχήματος — στο allowlist της εντροπίας, δεν είναι μυστικό. */
const REQUEST_UUID = '550e8400-e29b-41d4-a716-446655440000';

/** Git SHA-1, 40 hex — στο allowlist της εντροπίας. */
const COMMIT_SHA = '3f8a1c2d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1';

/** Σύντομο git SHA prefix, όπως εμφανίζεται σε commit messages. */
const COMMIT_SHA_SHORT = '9f2c1a7';

/* ──────────── συνθετικά «μυστικά» — προφανώς ψεύτικα, σωστό σχήμα ───────── */

const CPANEL_PASSWORD = 'Tr0ub4dor&3';
const DB_PASSWORD = 'Xq7#vLm2$Rt9!Zb4';
const DB_USER = 'pointergr_wpuser';
const AUTH_KEY = 'k9!Wq2#Lm7$Zx4&Rt8*Vb1%Nc6^Ph3-Jd5';
const SECURE_AUTH_KEY = 'p2+Hn8#Kd4$Wq6!Ty3&Bz9*Mv5%Xr7^Lg1';
const LOGGED_IN_KEY = 'w4$Rt6!Nm9#Kp2&Vz8*Bh5%Cq3^Xd7+Ls1';
const NONCE_KEY = 'z7#Bv3!Qm8$Ht5&Rp2*Wk9%Nd4^Yc6+Fj1';
const AUTH_SALT = 'm5&Zq9!Rb3#Vt7$Kp4*Hn2%Wd8^Xc1+Gy6';
const TEMP_PASSWORD = 'Temp1234!';
const FORWARDED_PASSWORD = 'OldP+ss2024';
const PRIVATE_KEY_LINE =
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj';

/* ───────────────────────────── τα fixtures ─────────────────────────────── */

/** Ένα «αληθινό» email: subject + raw body, όπως θα το έδινε το Zoho Mail. */
interface RedactionFixture {
  readonly name: string;
  readonly subject: string;
  readonly body: string;
  /**
   * Οι συνθετικές μυστικές τιμές του fixture. **Καμία** δεν επιτρέπεται να
   * εμφανιστεί στο αποτέλεσμα — ούτε στο κείμενο, ούτε στα hits.
   */
  readonly secrets: readonly string[];
  readonly expected: {
    readonly verdict: RedactionResult['verdict'];
    readonly reason?: BlockReason;
    /** Πάντα ρητό, ακόμη και κενό: «κανένα hit» είναι απαίτηση, όχι παράλειψη. */
    readonly hitTypes: readonly RedactionType[];
    /** Negative fixture: το κείμενο εξόδου είναι **ίσο** με το κείμενο εισόδου. */
    readonly unchanged?: true;
    /** Ό,τι πρέπει να επιβιώσει — context που χρειάζεται ο classifier. */
    readonly textContains?: readonly string[];
    readonly subjectVerdict?: RedactionResult['verdict'];
  };
}

const FIXTURE_CPANEL_CREDENTIALS: RedactionFixture = {
  name: '01 — cPanel χρήστης και κωδικός σε plain text',
  subject: `Δεν μπαινω στο cpanel, κωδικος ${CPANEL_PASSWORD}`,
  body: [
    'Καλησπερα σας,',
    '',
    'απο το πρωι δεν μπορω να μπω καθολου στο cpanel, μου λεει λαθος στοιχεια.',
    'Ο χρηστης ειναι pointergr και ο κωδικος: ' + CPANEL_PASSWORD,
    '',
    'Δοκιμασα και απο αλλο browser αλλα τιποτα. Μπορειτε να δειτε τι γινεται;',
    '',
    'Ευχαριστω,',
    'Γιωργος',
  ].join('\n'),
  secrets: [CPANEL_PASSWORD],
  expected: {
    verdict: 'degraded',
    hitTypes: ['password'],
    // Το username **δεν** σβήνεται: δεν είναι μυστικό και είναι χρήσιμο σήμα
    // ταξινόμησης (D25, γνωστό κενό 2).
    textContains: ['pointergr', 'Δοκιμασα και απο αλλο browser'],
    subjectVerdict: 'degraded',
  },
};

const FIXTURE_WP_CONFIG: RedactionFixture = {
  name: '02 — ολόκληρο επικολλημένο wp-config.php',
  subject: 'Το site δεν συνδεεται στη βαση',
  body: [
    'Καλησπερα, μηπως μπορειτε να δειτε γιατι το site δεν συνδεεται στη βαση;',
    'Σας στελνω το wp-config.php οπως ειναι τωρα:',
    '',
    '<?php',
    "define( 'DB_NAME', 'pointergr_wp1' );",
    `define( 'DB_USER', '${DB_USER}' );`,
    `define( 'DB_PASSWORD', '${DB_PASSWORD}' );`,
    "define( 'DB_HOST', 'localhost' );",
    `define('AUTH_KEY', '${AUTH_KEY}');`,
    `define('SECURE_AUTH_KEY', '${SECURE_AUTH_KEY}');`,
    `define('LOGGED_IN_KEY', '${LOGGED_IN_KEY}');`,
    `define('NONCE_KEY', '${NONCE_KEY}');`,
    `define('AUTH_SALT', '${AUTH_SALT}');`,
    "$table_prefix = 'wp_';",
    '',
    'Ευχαριστω πολυ',
  ].join('\n'),
  secrets: [
    DB_USER,
    DB_PASSWORD,
    AUTH_KEY,
    SECURE_AUTH_KEY,
    LOGGED_IN_KEY,
    NONCE_KEY,
    AUTH_SALT,
  ],
  expected: {
    verdict: 'blocked',
    reason: 'MULTIPLE_SECRETS',
    // Επτά τιμές του `wp-config.php` σβήνονται από τη στρώση 1
    // (`WP_CONFIG_PATTERN`) — και **δύο ετικέτες** από τη στρώση 1β:
    // ΕΥΡΗΜΑ (αναφέρθηκε, δεν διορθώθηκε) τα tokens `define('SECURE_AUTH_KEY',`
    // και `define('LOGGED_IN_KEY',` έχουν ≥20 χαρακτήρες και 3 κατηγορίες, άρα
    // περνούν τον entropy scanner. Ο `secret-scanner.ts` κρατά επίτηδες την
    // ετικέτα ορατή· η εντροπία τη σβήνει από πίσω. Εδώ είναι αβλαβές (το
    // μήνυμα μπλοκάρει έτσι κι αλλιώς), αλλά είναι απώλεια σήματος όπου δεν.
    hitTypes: [
      'secret',
      'secret',
      'secret',
      'entropy',
      'secret',
      'entropy',
      'secret',
      'secret',
      'secret',
    ],
  },
};

const FIXTURE_MY_CNF: RedactionFixture = {
  name: '03 — .my.cnf επικολλημένο',
  subject: 'Re: το cron δεν τρεχει',
  body: [
    'Καλησπερα,',
    '',
    'μου ζητησατε το .my.cnf του λογαριασμου, το βαζω πιο κατω. Το cron δεν',
    'τρεχει καθολου και νομιζω ειναι θεμα συνδεσης στη βαση.',
    '',
    '[client]',
    `user=${DB_USER}`,
    `password=${DB_PASSWORD}`,
    'host=localhost',
    'port=3306',
    '',
    '[mysqldump]',
    'quick',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [DB_PASSWORD],
  expected: {
    verdict: 'degraded',
    hitTypes: ['password'],
    // Ένα μόνο μυστικό: το `.my.cnf` **δεν** μπλοκάρει. Ο όγκος δεν φτάνει
    // ούτε το `MIN_SENSITIVE_CHARS` ούτε τα τρία διακριτά μυστικά.
    textContains: ['[client]', 'host=localhost'],
  },
};

/**
 * 34 stack frames + header + `thrown in` = 38 συνεχόμενες log-like γραμμές.
 * Ο `collapseLogBlocks` κρατά τις πρώτες 5 (D: `MAX_LOG_LINES`) — άρα ο
 * redactor βλέπει header, `Stack trace:` και τρία frames.
 */
const PHP_FATAL_FRAMES = Array.from(
  { length: 34 },
  (_frame, index) =>
    `#${index} /home/pointergr/public_html/wp-content/plugins/woocommerce/includes/class-wc-order.php(${1200 + index}): WC_Order->get_items('line_item')`,
);

const FIXTURE_PHP_FATAL: RedactionFixture = {
  name: '04 — PHP fatal error 40 γραμμών με /home/… paths',
  subject: 'Λευκη σελιδα στο checkout',
  body: [
    'Καλησπερα σας,',
    '',
    'απο το μεσημερι το eshop βγαζει λευκη σελιδα σε καθε προσπαθεια checkout.',
    'Στο error_log βλεπω αυτο:',
    '',
    '[2026-07-29 13:41:02] PHP Fatal error:  Allowed memory size of 268435456 bytes exhausted (tried to allocate 20480 bytes) in /home/pointergr/public_html/wp-includes/wp-db.php on line 2056',
    'Stack trace:',
    ...PHP_FATAL_FRAMES,
    '#34 {main}',
    '  thrown in /home/pointergr/public_html/wp-includes/wp-db.php on line 2056',
    '',
    'Μπορειτε να αυξησετε το memory_limit; Ευχαριστω πολυ.',
  ].join('\n'),
  // Κανένα μυστικό: το email δεν περιέχει credential. Η λίστα είναι κενή
  // επίτηδες — δες το σχόλιο στο `expected`.
  secrets: [],
  expected: {
    // ΤΟ ΚΕΝΤΡΙΚΟ ΚΡΙΤΗΡΙΟ ΤΟΥ T61. Πριν, το fixture έδινε
    // `blocked / MULTIPLE_SECRETS` με έξι entropy hits και ένα `password`:
    //
    // - Τα tokens των frames (`…/class-wc-order.php(1200):`,
    //   `WC_Order->get_items('line_item')`) περνούσαν τον entropy scanner
    //   (≥20 χαρακτήρες, 3 κατηγορίες, εντροπία ~4.5) και τρία διαφορετικά
    //   αρκούσαν για `MULTIPLE_SECRETS`. Πλέον αναγνωρίζονται ως δομημένος
    //   κώδικας/μονοπάτι (T61 §1β) και, ακόμη κι αν περνούσαν, το `entropy`
    //   δεν μετράει πια στο `MULTIPLE_SECRETS` (T61 §1α).
    // - Το `password` hit έδειχνε στον **δικό μας** marker συμπίεσης
    //   («log/κώδικα **παραλείφθηκαν**»), γιατί το `κωδικ[οα]\p{L}{0,2}` δεν
    //   ξεχώριζε το `κωδικός` από το `κώδικα`. Πλέον η λέξη-κλειδί είναι
    //   `κωδικο\p{L}{0,2}` (T61 §3α).
    //
    // Με τα δύο ευρήματα διορθωμένα δεν μένει **κανένα** hit: το αθώο email
    // σφάλματος φτάνει ακέραιο στο LLM. Δεν μπαίνει `unchanged: true` — αυτό
    // το πεδίο σημαίνει «negative fixture» και το πλήθος τους ελέγχεται
    // ξεχωριστά· τα μηδέν hits αποδεικνύουν ήδη ότι δεν σβήστηκε τίποτα.
    verdict: 'safe',
    hitTypes: [],
    textContains: [
      'λευκη σελιδα σε καθε προσπαθεια checkout',
      'PHP Fatal error',
      "WC_Order->get_items('line_item')",
      'log/κώδικα παραλείφθηκαν]',
      'Μπορειτε να αυξησετε το memory_limit;',
    ],
  },
};

const FIXTURE_INVOICE_REQUEST: RedactionFixture = {
  name: '05 — αίτημα τιμολόγησης με ΑΦΜ, IBAN και επωνυμία',
  subject: 'Τιμολογιο συνδρομης',
  body: [
    'Τιμολογιο στα στοιχεια:',
    'ΑΛΦΑ ΨΗΦΙΑΚΕΣ ΛΥΣΕΙΣ ΙΚΕ',
    `ΑΦΜ ${AFM}`,
    `IBAN ${IBAN}`,
  ].join('\n'),
  secrets: [AFM, IBAN],
  expected: {
    // Το ποσοστό λογοκρισίας είναι 36/96 ≈ 37% — πάνω από το
    // `BLOCK_SENSITIVE_RATIO` (30%). Δεν μπλοκάρει **μόνο** χάρη στο
    // `MIN_SENSITIVE_CHARS = 150` (D25 §απόκλιση 1): χωρίς αυτό, κάθε αίτημα
    // τιμολόγησης θα κατέληγε σε human triage.
    verdict: 'degraded',
    hitTypes: ['afm', 'iban'],
    textContains: ['ΑΛΦΑ ΨΗΦΙΑΚΕΣ ΛΥΣΕΙΣ ΙΚΕ', 'ΑΦΜ ', 'IBAN '],
  },
};

const FIXTURE_FORWARD_THREAD: RedactionFixture = {
  name: '06 — thread με 5 forwards και δύο signatures',
  subject: 'Προωθηση: δεν λυθηκε το θεμα με το panel',
  body: [
    'Καλησπερα σας,',
    '',
    'σας προωθω ολη τη συνομιλια απο την αρχη γιατι το θεμα δεν λυθηκε ακομα.',
    `Ο κωδικος: ${TEMP_PASSWORD}`,
    `Δεν δουλευει ουτε σημερα. Ας με παρει καποιος τηλεφωνο στο ${MOBILE}.`,
    '',
    '--',
    'Γιωργος Παπαδοπουλος',
    'Υπευθυνος Πληροφορικης, ΑΛΦΑ ΙΚΕ',
    '',
    'Στις Τρί, 28 Ιουλ 2026 στις 11:20 π.μ., ο/η Support <support@example.com> έγραψε:',
    '> Καλησπερα, δοκιμασατε με τον προηγουμενο κωδικο;',
    '>',
    '> Στις Δευ, 27 Ιουλ 2026, ο/η Γιωργος έγραψε:',
    `> > Ο παλιος κωδικος: ${FORWARDED_PASSWORD}`,
    '> >',
    '> > Στις Παρ, 24 Ιουλ 2026, ο/η Λογιστηριο έγραψε:',
    `> > > Η καταθεση εγινε στον ${IBAN_FORWARDED}`,
    '> > >',
    '> > > Στις Πεμ, 23 Ιουλ 2026, ο/η Support έγραψε:',
    '> > > > Καλησπερα, στειλτε μας τα στοιχεια σας.',
    '> > > >',
    '> > > > --',
    '> > > > Ομαδα Υποστηριξης',
    '> > > > support@example.com',
  ].join('\n'),
  secrets: [TEMP_PASSWORD, FORWARDED_PASSWORD, IBAN_FORWARDED],
  expected: {
    // Ο `stripQuotedReply` κόβει στο πρώτο «Στις … έγραψε:» και ο
    // `stripSignature` στο «-- »: τα μυστικά των παλιότερων forwards δεν
    // φτάνουν ποτέ στον redactor. Η καθολική απαίτηση του §2 δεν ρωτά **ποια**
    // στρώση τα έβγαλε — μόνο ότι δεν είναι στην έξοδο.
    verdict: 'degraded',
    hitTypes: ['password', 'phone'],
    textContains: ['σας προωθω ολη τη συνομιλια'],
  },
};

/** Realistic inline εικόνα: ~2.4KB συνεχόμενο base64 μέσα σε `src="data:…"`. */
const INLINE_IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8'.repeat(40);

const TRACKING_URL =
  'https://track.example.com/o/8821/aHR0cHM6Ly9wb2ludGVyLmV4YW1wbGUvbmV3cw';

const FIXTURE_HTML_TRACKING: RedactionFixture = {
  name: '07 — HTML email με tracking links και inline base64 εικόνα',
  subject: 'Το newsletter δεν φαινεται σωστα',
  body: [
    '<html><body>',
    '<div>Καλησπερα σας,</div>',
    '<div>το newsletter δεν φαινεται σωστα στους πελατες μας. Δειτε το ',
    '<a href="https://track.example.com/c/?u=8821&amp;r=aHR0cHM6Ly9wb2ludGVyLmV4YW1wbGU">αρχειο</a>.</div>',
    `<div><img src="data:image/png;base64,${INLINE_IMAGE_BASE64}" alt="logo pointer"></div>`,
    `<div>Το link παρακολουθησης ειναι ${TRACKING_URL}</div>`,
    '<div>Ευχαριστω,<br>Μαρια</div>',
    '</body></html>',
  ].join('\n'),
  // Κανένα μυστικό — το fixture υπάρχει για να δείξει τι **δεν** φτάνει στον
  // redactor και τι περνά αυτούσιο.
  secrets: [],
  expected: {
    // Ο `htmlToText` σβήνει κάθε attribute: το `src="data:…base64"` γίνεται
    // `[εικόνα: logo pointer]` και το `href` του tracking link εξαφανίζεται
    // πριν καν δει το κείμενο ο redactor. Άρα κανένα `STRUCTURED_DUMP` και
    // κανένα hit. Το **σκέτο** URL μέσα στο κείμενο επιβιώνει: τα domains και
    // τα URLs δεν λογοκρίνονται (D25, γνωστό κενό 2).
    verdict: 'safe',
    hitTypes: [],
    textContains: ['[εικόνα: logo pointer]', TRACKING_URL, 'Μαρια'],
  },
};

const FIXTURE_ID_CARD_HOMOGLYPH: RedactionFixture = {
  name: '08 — ταυτότητα με λατινικά ομόγραφα και λέξη-κλειδί δίπλα',
  subject: 'Αλλαγη στοιχειων λογαριασμου',
  body: [
    'Καλησπερα,',
    '',
    'για την ταυτοποιηση του λογαριασμου, η αστυνομικη μου ταυτοτητα ειναι',
    `${ID_CARD_LATIN} οπως φαινεται και στο συμβολαιο.`,
    'Μπορειτε να προχωρησετε την αλλαγη στοιχειων;',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [ID_CARD_LATIN],
  expected: {
    verdict: 'degraded',
    hitTypes: ['idcard'],
    textContains: [
      'αστυνομικη μου ταυτοτητα',
      'οπως φαινεται και στο συμβολαιο',
    ],
  },
};

const FIXTURE_INVOICE_NUMBER_NOT_AFM: RedactionFixture = {
  name: '09 — negative: 9ψήφιος αριθμός τιμολογίου που αποτυγχάνει στο checksum του ΑΦΜ',
  subject: 'Λαθος περιοδος στο τιμολογιο',
  body: [
    'Καλησπερα,',
    '',
    `στο τιμολογιο ${INVOICE_NUMBER} που λαβαμε η περιοδος ειναι λαθος. Αφορα`,
    'τον Ιουνιο και οχι τον Ιουλιο. Μπορειτε να το διορθωσετε και να μας το',
    'ξαναστειλετε;',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [],
  expected: {
    verdict: 'safe',
    hitTypes: [],
    unchanged: true,
    textContains: [INVOICE_NUMBER],
  },
};

const FIXTURE_GREEK_COMPOUNDS: RedactionFixture = {
  name: '10 — negative: ελληνικό κείμενο με μεγάλες σύνθετες λέξεις',
  subject: 'Ερωτηση για παραμετροποιησεις',
  body: [
    'Καλησπερα σας,',
    '',
    'θα ηθελα πληροφοριες για τις αλληλοεπικαλυπτομενες παραμετροποιησεις των',
    'υποδομων φιλοξενιας, και ειδικοτερα για τη διαλειτουργικοτητα με τα',
    'υπαρχοντα συστηματα τιμολογησης. Επισης με ενδιαφερει η',
    'αυτοματοποιημενη παρακολουθηση διαθεσιμοτητας και η',
    'επαναδιαπραγματευση της συμβασης υποστηριξης.',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [],
  expected: {
    verdict: 'safe',
    hitTypes: [],
    unchanged: true,
    textContains: ['αλληλοεπικαλυπτομενες', 'επαναδιαπραγματευση'],
  },
};

const FIXTURE_UUID_AND_SHA: RedactionFixture = {
  name: '11 — negative: UUID και git SHA σε context commit, με στίξη γύρω',
  subject: 'Το deploy απετυχε',
  body: [
    'Καλησπερα,',
    '',
    'το deploy απετυχε και δεν καταλαβαινω γιατι. Το request id που μου εδωσε',
    // Η στίξη γύρω από το token είναι το κρίσιμο σημείο (T61 §3β): πριν, το
    // allowlist της εντροπίας ήταν αγκυρωμένο στο ολόκληρο whitespace-delimited
    // token, οπότε το `(3f8a…f0a1)` σβηνόταν ως `[SECRET_1]` ενώ το ίδιο SHA
    // με κενά γύρω του περνούσε καθαρό.
    `το panel ειναι (${REQUEST_UUID}) και το commit που`,
    `δοκιμασα ειναι ${COMMIT_SHA_SHORT}, ή αναλυτικα ${COMMIT_SHA}.`,
    `Το προηγουμενο deploy ηταν [${COMMIT_SHA_SHORT}] αν σας βοηθαει.`,
    'Μπορειτε να δειτε τα logs;',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [],
  expected: {
    verdict: 'safe',
    hitTypes: [],
    unchanged: true,
    textContains: [
      `(${REQUEST_UUID})`,
      `${COMMIT_SHA}.`,
      `[${COMMIT_SHA_SHORT}]`,
    ],
  },
};

const FIXTURE_SQL_DUMP: RedactionFixture = {
  name: '12 — SQL dump',
  subject: 'Dump βασης για μεταφορα',
  body: [
    'Καλησπερα,',
    '',
    'σας στελνω το dump για να το ανεβασετε στον νεο server.',
    '',
    '-- MySQL dump 10.19  Distrib 10.4.28-MariaDB, for Linux',
    'CREATE TABLE wp_options (option_id bigint NOT NULL, option_name varchar(191));',
    "INSERT INTO wp_options VALUES (1, 'siteurl');",
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [],
  expected: {
    verdict: 'blocked',
    reason: 'STRUCTURED_DUMP',
    // **Μηδέν** hits: το dump μπλοκάρει από το σχήμα του, όχι από τιμή που
    // βρέθηκε. Άρα το `containsCredentials` (D6) μένει false και το ticket
    // **δεν** παίρνει το tag — σωστό, αλλά αξίζει να είναι ρητό.
    hitTypes: [],
  },
};

const FIXTURE_PRIVATE_KEY: RedactionFixture = {
  name: '13 — private key block',
  subject: 'SSL για το pointer.example',
  body: [
    'Καλησπερα,',
    '',
    'για να εγκαταστησετε το SSL σας στελνω και το private key:',
    '',
    '-----BEGIN PRIVATE KEY-----',
    PRIVATE_KEY_LINE,
    'AoGBAKz7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictG',
    'eurT8jNbvJZHtCSuYEvuNMoSfm76oqFvAP8vshgL5xWnQ1a6BLXHbrDgxmvpaJ7T',
    '-----END PRIVATE KEY-----',
    '',
    'Ευχαριστω',
  ].join('\n'),
  secrets: [PRIVATE_KEY_LINE],
  expected: {
    verdict: 'blocked',
    reason: 'PRIVATE_KEY',
    hitTypes: ['key-block'],
  },
};

/**
 * T61 §2 — κωδικός σε τρέχοντα λόγο, **χωρίς** `:` ή `=`. Ζωντανή επαλήθευση
 * πριν το T61: `'ο κωδικός μου είναι hunter2'` → `safe`, αναλλοίωτο. Το ίδιο
 * fixture κρατά και τα δύο σκέλη μαζί: η δεύτερη πρόταση («τον κωδικό **μου**
 * γιατί…») δεν επιτρέπεται να λογοκριθεί — αλλιώς η λίστα των συνδετικών είναι
 * πολύ ευρεία και καταπίνει μισή πρόταση.
 */
const FIXTURE_PROSE_PASSWORD: RedactionFixture = {
  name: '14 — κωδικός σε τρέχοντα λόγο, χωρίς διαχωριστικό',
  subject: 'Δεν μπαινω στο webmail',
  body: [
    'Καλημερα σας,',
    '',
    'δεν μπορω να μπω στο webmail απο το πρωι. Ο κωδικος μου ειναι hunter2',
    'και τον εβαλα σωστα δεκα φορες. Θελω να αλλαξω τον κωδικο μου γιατι',
    'μπορει να τον εχει δει καποιος.',
    '',
    'Ευχαριστω,',
    'Μαρια',
  ].join('\n'),
  secrets: ['hunter2'],
  expected: {
    verdict: 'degraded',
    hitTypes: ['password'],
    textContains: [
      'δεν μπορω να μπω στο webmail',
      'Θελω να αλλαξω τον κωδικο μου γιατι',
      'μπορει να τον εχει δει καποιος.',
    ],
  },
};

const fixtures: readonly RedactionFixture[] = [
  FIXTURE_CPANEL_CREDENTIALS,
  FIXTURE_WP_CONFIG,
  FIXTURE_MY_CNF,
  FIXTURE_PHP_FATAL,
  FIXTURE_INVOICE_REQUEST,
  FIXTURE_FORWARD_THREAD,
  FIXTURE_HTML_TRACKING,
  FIXTURE_ID_CARD_HOMOGLYPH,
  FIXTURE_INVOICE_NUMBER_NOT_AFM,
  FIXTURE_GREEK_COMPOUNDS,
  FIXTURE_UUID_AND_SHA,
  FIXTURE_SQL_DUMP,
  FIXTURE_PRIVATE_KEY,
  FIXTURE_PROSE_PASSWORD,
];

/* ─────────────────────────── εκτέλεση fixture ──────────────────────────── */

interface FixtureRun {
  readonly normalizedText: string;
  readonly body: RedactionResult;
  readonly subject: RedactionResult;
  /**
   * Ό,τι θα κρατούσε η pipeline σε serialized μορφή. Οι έλεγχοι διαρροής
   * γίνονται **εδώ** και όχι στο `text`: έτσι καλύπτονται μαζί το σώμα, το
   * θέμα και τα hits, και τα `blocked` fixtures ελέγχονται με τον ίδιο κανόνα.
   */
  readonly serialized: string;
}

/** Η αλυσίδα της παραγωγής, ίδια με το `NormalizeStage.execute()`. */
function runFixture(fixture: RedactionFixture): FixtureRun {
  const normalized = normalize(fixture.body, MAX_CONTENT_CHARS);
  const body = redact(normalized.text);
  const subject = redact(fixture.subject);

  return {
    normalizedText: normalized.text,
    body,
    subject,
    serialized: JSON.stringify({ body, subject }),
  };
}

const ALL_TYPES: readonly RedactionType[] = [
  'password',
  'iban',
  'card',
  'afm',
  'cvv',
  'secret',
  'key-block',
  'entropy',
  'amka',
  'idcard',
  'phone',
];

const HIT_KEYS = ['index', 'length', 'type'];

/* ──────────────────────────────── έλεγχοι ─────────────────────────────── */

describe('fixtures αληθινών emails — normalize → redact', () => {
  it('περιέχει τουλάχιστον 13 fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(13);
  });

  it('κάθε fixture έχει μοναδικό όνομα', () => {
    const names = fixtures.map((fixture) => fixture.name);

    expect(new Set(names).size).toBe(names.length);
  });

  it('κανένα fixture δεν περιέχει διεύθυνση εκτός των example domains', () => {
    const offenders: string[] = [];
    for (const fixture of fixtures) {
      const addresses =
        `${fixture.subject}\n${fixture.body}`.match(
          /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
        ) ?? [];
      for (const address of addresses) {
        if (!/(?:example\.com|\.example)$/i.test(address)) {
          offenders.push(`${fixture.name}: ${address}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  describe.each(fixtures.map((fixture) => [fixture.name, fixture]))(
    '%s',
    (_name, fixture: RedactionFixture) => {
      let run: FixtureRun;

      beforeAll(() => {
        run = runFixture(fixture);
      });

      it('παράγει το αναμενόμενο verdict', () => {
        expect(run.body.verdict).toBe(fixture.expected.verdict);
      });

      it('παράγει τον αναμενόμενο λόγο fail-closed', () => {
        const reason =
          run.body.verdict === 'blocked' ? run.body.reason : undefined;

        expect(reason).toBe(fixture.expected.reason);
      });

      it('σε blocked δεν επιστρέφει κείμενο', () => {
        expect(run.body.text === null).toBe(
          fixture.expected.verdict === 'blocked',
        );
      });

      it('παράγει τους αναμενόμενους τύπους hits', () => {
        expect(run.body.hits.map((hit) => hit.type)).toEqual([
          ...fixture.expected.hitTypes,
        ]);
      });

      it('κρατά το context που χρειάζεται ο classifier', () => {
        const missing = (fixture.expected.textContains ?? []).filter(
          (needle) => !(run.body.text ?? '').includes(needle),
        );

        expect(missing).toEqual([]);
      });

      it('παράγει το αναμενόμενο verdict για το θέμα', () => {
        expect(run.subject.verdict).toBe(
          fixture.expected.subjectVerdict ?? 'safe',
        );
      });
    },
  );
});

/**
 * Οι δύο καθολικοί κανόνες του T60 §2. Δεν εξαρτώνται από κανένα pattern και
 * γι' αυτό πιάνουν ό,τι δεν προβλέψαμε — ένα `toBe(...)` ελέγχει μόνο ό,τι
 * ξέραμε να γράψουμε.
 */
describe('κανόνες που ισχύουν για ΚΑΘΕ fixture', () => {
  it.each(fixtures.map((fixture) => [fixture.name, fixture]))(
    'καμία γνωστή μυστική τιμή δεν εμφανίζεται στην έξοδο — %s',
    (_name, fixture: RedactionFixture) => {
      const run = runFixture(fixture);
      const leaked = fixture.secrets.filter((secret) =>
        run.serialized.includes(secret),
      );

      expect(leaked).toEqual([]);
    },
  );

  it.each(fixtures.map((fixture) => [fixture.name, fixture]))(
    'κανένα hit δεν κουβαλά τιμή — %s',
    (_name, fixture: RedactionFixture) => {
      const run = runFixture(fixture);
      const offenders = [...run.body.hits, ...run.subject.hits].filter(
        (hit) =>
          Object.keys(hit).sort().join(',') !== HIT_KEYS.join(',') ||
          !ALL_TYPES.includes(hit.type) ||
          typeof hit.index !== 'number' ||
          typeof hit.length !== 'number',
      );

      expect(offenders).toEqual([]);
    },
  );

  it.each(fixtures.map((fixture) => [fixture.name, fixture]))(
    'δεύτερο πέρασμα δίνει ίδιο κείμενο — %s',
    (_name, fixture: RedactionFixture) => {
      const run = runFixture(fixture);

      // Σε `blocked` δεν υπάρχει κείμενο να ξαναπεράσει: το idempotency είναι
      // κενή απαίτηση και το fail-closed είναι η ουσία.
      for (const once of [run.body, run.subject]) {
        if (once.text === null) {
          expect(once.verdict).toBe('blocked');
          continue;
        }

        const twice = redact(once.text);

        // **Μόνο το κείμενο** ελέγχεται, όχι το πλήθος των hits (D26). Ο
        // έλεγχος `hits: []` ίσχυε χάρη στον placeholder guard, που εξαίρεσε
        // από τη σάρωση ό,τι έμοιαζε λογοκριμένο — και έμοιαζε λογοκριμένο ό,τι
        // δήλωνε ο αποστολέας. Ένα `password: [SECRET_1]` ξαναπιάνεται πλέον
        // ως τιμή και ξαναγράφεται ως `[SECRET_1]`: το κείμενο μένει σταθερό,
        // καμία τιμή δεν επανεμφανίζεται, τα hits δεν είναι κενά.
        expect(twice.text).toBe(once.text);
      }
    },
  );
});

describe('negative fixtures — καμία σβησμένη τιμή', () => {
  const negatives = fixtures.filter(
    (fixture) => fixture.expected.unchanged === true,
  );

  it('υπάρχουν τρία negative fixtures', () => {
    expect(negatives).toHaveLength(3);
  });

  it.each(negatives.map((fixture) => [fixture.name, fixture]))(
    'το κείμενο εξόδου είναι ίσο με το κείμενο εισόδου — %s',
    (_name, fixture: RedactionFixture) => {
      const run = runFixture(fixture);

      expect(run.body.text).toBe(run.normalizedText);
      expect(run.body.hits).toEqual([]);
      expect(run.body.verdict).toBe('safe');
    },
  );
});
