import { htmlToText } from './html-to-text';

/**
 * Καθαρισμός του **output του LLM** πριν γραφτεί σε εξωτερικό API (Zoho Desk).
 *
 * Το output του μοντέλου είναι δυνητικά υπαγορευμένο από εχθρικό email, άρα
 * θεωρείται untrusted όσο και το input. Το ticket subject/description του Desk
 * αποδίδεται ως HTML — χωρίς αυτό το πέρασμα ένα `<img onerror=...>` που
 * «πρότεινε» ο επιτιθέμενος θα κατέληγε αυτούσιο στο ticket.
 *
 * ΚΑΝΟΝΑΣ: καμία string interpolation προς άλλο API χωρίς αυτό το πέρασμα.
 */

/** Ταυτίζεται με το `CLASSIFICATION_LIMITS.suggestedSubject` του zod schema. */
export const SUBJECT_MAX_LENGTH = 120;

/** Ταυτίζεται με το `CLASSIFICATION_LIMITS.summary` του zod schema. */
export const SUMMARY_MAX_LENGTH = 500;

/**
 * Πόσες φορές το πολύ ξετυλίγουμε markup. Κάθε πέρασμα του `htmlToText`
 * αφαιρεί tags **και** αποκωδικοποιεί entities, οπότε ένα διπλά κωδικοποιημένο
 * `&lt;script&gt;` γίνεται `<script>` στο πρώτο πέρασμα και αφαιρείται στο
 * δεύτερο. Το όριο σταματά κακόβουλα βαθιά nested payloads.
 */
const MAX_UNWRAP_PASSES = 5;

/** Control chars — δεν διατηρείται κανένας, ούτε newline. */
// eslint-disable-next-line no-control-regex
const ALL_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Control chars εκτός από newline (`\n`) και tab (`\t`). */
const CONTROL_CHARS_EXCEPT_NEWLINE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Ημιτελής HTML entity στο τέλος, από το hard trim (π.χ. `&l`). */
const DANGLING_ENTITY = /&[a-z#][a-z0-9]{0,7}$/i;

/**
 * Ξετυλίγει markup μέχρι το κείμενο να σταθεροποιηθεί. Το fixpoint είναι
 * απαραίτητο: ένα `<scr<script>ipt>` ή ένα διπλά κωδικοποιημένο payload δεν
 * καθαρίζεται με ένα μόνο πέρασμα.
 */
function unwrapMarkup(text: string): string {
  let current = text;

  for (let pass = 0; pass < MAX_UNWRAP_PASSES; pass += 1) {
    const next = htmlToText(current);
    if (next === current) {
      return next;
    }
    current = next;
  }

  return current;
}

/**
 * Ό,τι γωνιακή παρένθεση επιβίωσε (σπασμένο tag χωρίς κλείσιμο, σκέτο `<`)
 * γίνεται entity. Δεν τη σβήνουμε: το κείμενο διατηρεί το νόημά του, αλλά
 * παύει να μπορεί να σχηματίσει tag στον παραλήπτη.
 */
function neutralizeAngleBrackets(text: string): string {
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function hardTrim(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength).replace(DANGLING_ENTITY, '');
}

/**
 * Για πεδία μίας γραμμής (ticket subject): κανένα newline, καμία control
 * ακολουθία, συμπτυγμένα κενά.
 */
export function sanitizeSingleLine(input: string, maxLength: number): string {
  const withoutMarkup = neutralizeAngleBrackets(unwrapMarkup(input));
  const singleLine = withoutMarkup
    .replace(/[\r\n\t]+/g, ' ')
    .replace(ALL_CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();

  return hardTrim(singleLine, maxLength);
}

/**
 * Για πεδία πολλών γραμμών (ticket description): διατηρεί τις αλλαγές γραμμής,
 * αφαιρεί τα υπόλοιπα control chars.
 */
export function sanitizeMultiline(input: string, maxLength: number): string {
  const withoutMarkup = neutralizeAngleBrackets(unwrapMarkup(input));
  const cleaned = withoutMarkup
    .replace(CONTROL_CHARS_EXCEPT_NEWLINE, '')
    .trim();

  return hardTrim(cleaned, maxLength);
}

/** `ClassificationResult.suggestedSubject` → Zoho Desk ticket subject. */
export function sanitizeSubject(input: string): string {
  return sanitizeSingleLine(input, SUBJECT_MAX_LENGTH);
}

/** `ClassificationResult.summary` → Zoho Desk ticket description. */
export function sanitizeSummary(input: string): string {
  return sanitizeMultiline(input, SUMMARY_MAX_LENGTH);
}
