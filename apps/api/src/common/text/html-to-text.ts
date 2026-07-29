/** Μέγιστο μήκος του alt που επιτρέπουμε στο placeholder — untrusted input. */
const MAX_ALT_LENGTH = 80;

/**
 * Alt που είναι απλά ένα γενόσημο filename εικόνας (π.χ. `image001.png`,
 * `IMG_20230101.jpg`) δεν προσθέτει καμία πληροφορία πάνω από το σκέτο
 * `[εικόνα]` — προτιμάμε τη μικρότερη, καθαρότερη μορφή.
 */
const GENERIC_ALT_PATTERN =
  /^(?:image|img|picture|pic|photo|screenshot|dsc|εικόνα)[-_ ]?\d*\.(?:png|jpe?g|gif|bmp|webp|svg|tiff?)$/i;

/** Αναγνωρίζει το attribute `alt="…"` / `alt='…'` / `alt=…` μέσα σε ένα `<img …>` tag. */
const ALT_ATTRIBUTE = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/**
 * Καθαρίζει το `alt` (untrusted, προέρχεται απευθείας από το email) πριν
 * μπει σε placeholder:
 * - control chars / newlines → κενό, ώστε να μη σπάσει τη μορφή σε μία γραμμή.
 * - `[` και `]` αφαιρούνται: είναι οι οριοθέτες του placeholder μας — αν
 *   επιτρέπονταν, ένα κακόβουλο alt θα μπορούσε να κλείσει πρόωρα το
 *   `[εικόνα: …]` και να προσθέσει δικό του, πλαστό κείμενο μετά.
 * - κόβεται στα `MAX_ALT_LENGTH` χαρακτήρες — δεν αφήνουμε ένα τεράστιο alt
 *   να πλημμυρίσει το κείμενο που πάει και στο Desk και στο LLM.
 * - κενό, μόνο κενά, ή γενόσημο filename → null (δεν προσθέτει τίποτα).
 *
 * Το decode των HTML entities (π.χ. `&amp;`) γίνεται αργότερα, μαζί με το
 * υπόλοιπο κείμενο — δεν χρειάζεται να γίνει εδώ ξεχωριστά.
 */
function sanitizeAlt(rawAlt: string | undefined): string | null {
  if (!rawAlt) {
    return null;
  }

  let alt = rawAlt
    .replace(/[\r\n\t]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!alt) {
    return null;
  }

  if (GENERIC_ALT_PATTERN.test(alt)) {
    return null;
  }

  if (alt.length > MAX_ALT_LENGTH) {
    alt = alt.slice(0, MAX_ALT_LENGTH).trim();
  }

  return alt;
}

/** Μετατρέπει ένα ταιριασμένο `<img …>` tag σε ορατό placeholder κειμένου. */
function imgToPlaceholder(imgTag: string): string {
  const match = imgTag.match(ALT_ATTRIBUTE);
  const rawAlt = match ? (match[1] ?? match[2] ?? match[3]) : undefined;
  const alt = sanitizeAlt(rawAlt);

  return alt ? `[εικόνα: ${alt}]` : '[εικόνα]';
}

/**
 * Μετατρέπει HTML email body σε καθαρό plain text.
 * Αν το input είναι ήδη plain text, το περνά σχεδόν αυτούσιο.
 */
export function htmlToText(html: string): string {
  let text = html;

  // Αφαίρεση <script>/<style> μαζί με το περιεχόμενό τους.
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

  // Block-level tags → newline (κλείσιμο παραγράφου/div/li κ.λπ).
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, '\n');
  text = text.replace(/<(p|div|li|tr|h[1-6])[^>]*>/gi, '\n');

  // <img> → ορατό ίχνος («[εικόνα: alt]» ή «[εικόνα]»), ΠΡΙΝ σβηστούν όλα τα
  // υπόλοιπα tags παρακάτω — αλλιώς δεν θα υπάρχει τίποτα να αντικατασταθεί.
  text = text.replace(/<img\b[^>]*>/gi, (imgTag) => imgToPlaceholder(imgTag));

  // Αφαίρεση όλων των υπόλοιπων tags.
  text = text.replace(/<[^>]+>/g, '');

  // Decode βασικών HTML entities.
  text = decodeHtmlEntities(text);

  // Συμπύκνωση >2 συνεχόμενων newlines σε 2, καθαρισμός κενών γραμμών.
  text = text
    .split('\n')
    .map((line) => line.trim())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  text = text.trim();

  return text;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(parseInt(code, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(parseInt(code, 16)),
    );
}
