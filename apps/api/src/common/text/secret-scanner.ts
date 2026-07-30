export type SecretKind = 'secret' | 'key-block';

export interface SecretSpan {
  readonly kind: SecretKind;
  readonly index: number;
  readonly length: number;
}

/**
 * `-----BEGIN <οτιδήποτε>----- … -----END <οτιδήποτε>-----`, non-greedy,
 * πολλαπλών γραμμών. Χωρίς `END` (κομμένο key, π.χ. σε ημιτελές email) το
 * lazy `[\s\S]*?` επεκτείνεται μέχρι το `$` — τέλος κειμένου — γιατί ένα μισό
 * private key είναι εξίσου διαρροή με ένα ολόκληρο.
 */
const KEY_BLOCK_PATTERN =
  /-----BEGIN[^\n]*-----[\s\S]*?(?:-----END[^\n]*-----|$)/g;

function findKeyBlocks(text: string): SecretSpan[] {
  return [...text.matchAll(KEY_BLOCK_PATTERN)].map((match) => ({
    kind: 'key-block' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/**
 * Προθέματα γνωστών providers. Απαιτεί ≥16 μη-κενούς χαρακτήρες αμέσως μετά
 * το πρόθεμα (το token «μέχρι το whitespace»), ώστε ένα σκέτο `sk-` μέσα σε
 * πρόταση αγγλικού κειμένου να μην πιάνεται. Το lookbehind αποτρέπει matches
 * στη μέση μιας λέξης (π.χ. `risk-taking`).
 */
const PROVIDER_TOKEN_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9_])(?:sk-ant-|sk-|ghp_|gho_|github_pat_|AKIA|ASIA|xox[baprs]-|AIza|SG\.|glpat-|dop_v1_)\S{16,}`,
  'g',
);

function findProviderTokens(text: string): SecretSpan[] {
  return [...text.matchAll(PROVIDER_TOKEN_PATTERN)].map((match) => ({
    kind: 'secret' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/** JWT: `eyJ` + base64url, τρία μέρη χωρισμένα με τελείες. */
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

function findJwts(text: string): SecretSpan[] {
  return [...text.matchAll(JWT_PATTERN)].map((match) => ({
    kind: 'secret' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/**
 * Connection strings με credentials: σβήνεται ολόκληρο το URL, όχι μόνο ο
 * κωδικός — host και χρήστης δεν δίνουν επιπλέον σήμα ταξινόμησης στο LLM.
 * `mongodb+srv` πριν το `mongodb`, `mysqli` πριν το `mysql` κ.ο.κ. — ώστε το
 * μεγαλύτερο πρόθεμα να δοκιμαστεί πρώτα (αν και το backtracking θα έβρισκε
 * τη σωστή εναλλακτική έτσι κι αλλιώς, λόγω του ρητού `://` που ακολουθεί).
 */
const CONNECTION_STRING_PATTERN = new RegExp(
  String.raw`\b(?:mongodb\+srv|mongodb|mysqli|mysql|postgresql|postgres|redis|amqp|sftp|ftps|ftp|ssh)://[^\s:@/]+:[^\s@/]+@[^\s"']+`,
  'gi',
);

function findConnectionStrings(text: string): SecretSpan[] {
  return [...text.matchAll(CONNECTION_STRING_PATTERN)].map((match) => ({
    kind: 'secret' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/**
 * Basic auth σε http(s) URL. Ο χρήστης και ο κωδικός δεν επιτρέπουν `/`,
 * οπότε ένα απλό `https://host:8080/path` δεν πιάνεται: μετά τα ψηφία της
 * θύρας έρχεται `/` πριν βρεθεί το απαιτούμενο `@`, άρα το match αποτυγχάνει.
 */
const BASIC_AUTH_URL_PATTERN = /https?:\/\/[^\s:@/]+:[^\s@/]+@[^\s"']+/gi;

function findBasicAuthUrls(text: string): SecretSpan[] {
  return [...text.matchAll(BASIC_AUTH_URL_PATTERN)].map((match) => ({
    kind: 'secret' as const,
    index: match.index,
    length: match[0].length,
  }));
}

/**
 * `define('KEY', 'value')` του `wp-config.php`. Σβήνεται μόνο η τιμή· η
 * ετικέτα (`DB_PASSWORD`, …) μένει ορατή στο LLM. Το group 1 συλλαμβάνει τα
 * πάντα μέχρι και το ανοιγόμενο εισαγωγικό της τιμής, ώστε το μήκος του να
 * δίνει απευθείας το offset της τιμής μέσα στο match — χωρίς να χρειάζεται
 * το `d` flag για per-group indices.
 */
const WP_CONFIG_PATTERN = new RegExp(
  String.raw`(define\(\s*(['"])(?:DB_PASSWORD|DB_USER|AUTH_KEY|SECURE_AUTH_KEY|LOGGED_IN_KEY|NONCE_KEY|[A-Z_]*_SALT)\2\s*,\s*(['"]))([^'"]*)\3\s*\)`,
  'g',
);

function findWpConfigSecrets(text: string): SecretSpan[] {
  const spans: SecretSpan[] = [];
  for (const match of text.matchAll(WP_CONFIG_PATTERN)) {
    const prefix = match[1];
    const value = match[4];
    if (prefix === undefined || value === undefined) continue;
    spans.push({
      kind: 'secret',
      index: match.index + prefix.length,
      length: value.length,
    });
  }
  return spans;
}

/**
 * `password=…` / `pass=…` σε ini μορφή (`.my.cnf`), **μόνο** στην αρχή
 * γραμμής — διαφορετικό σχήμα από το layer 1α του `redactor.ts` (που δεν
 * απαιτεί θέση στην αρχή γραμμής και δέχεται και ελληνικές λέξεις-κλειδιά).
 * Δεν ξαναγράφουμε εκείνο τον μηχανισμό εδώ.
 */
const INI_PASSWORD_PATTERN = /^[ \t]*pass(?:word)?[ \t]*=[ \t]*(\S+)/gim;

function findIniPasswords(text: string): SecretSpan[] {
  const spans: SecretSpan[] = [];
  for (const match of text.matchAll(INI_PASSWORD_PATTERN)) {
    const [whole, value] = match;
    if (value === undefined) continue;
    spans.push({
      kind: 'secret',
      index: match.index + whole.length - value.length,
      length: value.length,
    });
  }
  return spans;
}

/** `whm…api…token`, `cpanel…token`, `plesk…secret` με τιμή δίπλα. */
const WHM_TOKEN_PATTERN =
  /\bwhm[a-z]*[ _-]*api[ _-]*token\b[ \t]*[:=][ \t]*(\S+)/gi;
const CPANEL_TOKEN_PATTERN =
  /\bcpanel[a-z]*[ _-]*token\b[ \t]*[:=][ \t]*(\S+)/gi;
const PLESK_SECRET_PATTERN =
  /\bplesk[a-z]*[ _-]*secret\b[ \t]*[:=][ \t]*(\S+)/gi;

function findHostingTokens(text: string): SecretSpan[] {
  const spans: SecretSpan[] = [];
  for (const pattern of [
    WHM_TOKEN_PATTERN,
    CPANEL_TOKEN_PATTERN,
    PLESK_SECRET_PATTERN,
  ]) {
    for (const match of text.matchAll(pattern)) {
      const [whole, value] = match;
      if (value === undefined) continue;
      spans.push({
        kind: 'secret',
        index: match.index + whole.length - value.length,
        length: value.length,
      });
    }
  }
  return spans;
}

/**
 * Στρώση 1: μυστικά χωρίς λέξη-κλειδί δίπλα — provider tokens, JWT,
 * connection strings, private key blocks, hosting-specific credentials
 * (wp-config, ini, WHM/cPanel/Plesk). Καμία επικάλυψη με τη στρώση 1α του
 * `redactor.ts` (password/iban/card/afm/cvv) — η σύνδεση των δύο στρώσεων
 * γίνεται στο T59.
 *
 * Επιστρέφει **μόνο** τύπο και θέση — ποτέ την τιμή, ούτε στο return ούτε σε
 * log. Ταξινομημένα κατά `index`.
 */
export function findSecrets(text: string): readonly SecretSpan[] {
  const spans: SecretSpan[] = [
    ...findKeyBlocks(text),
    ...findProviderTokens(text),
    ...findJwts(text),
    ...findConnectionStrings(text),
    ...findBasicAuthUrls(text),
    ...findWpConfigSecrets(text),
    ...findIniPasswords(text),
    ...findHostingTokens(text),
  ];
  return spans.sort((a, b) => a.index - b.index);
}
