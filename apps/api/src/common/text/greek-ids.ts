import { passesLuhn } from './luhn';
import { normalizeHomoglyphs } from './homoglyphs';

/**
 * ΑΦΜ: 9 ψηφία, βάρη 2^8…2^1 στα πρώτα 8, `(sum % 11) % 10 === lastDigit`.
 * Το `000000000` περνά αυτά τα μαθηματικά (sum 0) αλλά απορρίπτεται ρητά —
 * είναι σύνηθες placeholder σε τιμολόγια, όχι πραγματικό ΑΦΜ.
 */
export function isValidAfm(value: string): boolean {
  if (!/^\d{9}$/.test(value)) return false;
  if (value === '000000000') return false;

  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    sum += (value.charCodeAt(i) - 48) * 2 ** (8 - i);
  }
  const check = (sum % 11) % 10;
  return check === value.charCodeAt(8) - 48;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Ελέγχει μόνο ΗΗΜΜ (χωρίς αιώνα — το ΥΥ του ΑΜΚΑ είναι αμφίσημο 1955/2055).
 * Το 29/02 γίνεται πάντα δεκτό: χωρίς αιώνα δεν μπορούμε να ξέρουμε αν το
 * έτος είναι δίσεκτο, οπότε προτιμάμε να μην απορρίψουμε έγκυρα ΑΜΚΑ.
 */
function isValidGreekDateDDMM(ddmm: string): boolean {
  const day = Number(ddmm.slice(0, 2));
  const month = Number(ddmm.slice(2, 4));
  if (month < 1 || month > 12) return false;
  if (day === 29 && month === 2) return true;
  return day >= 1 && day <= DAYS_IN_MONTH[month - 1];
}

/**
 * ΑΜΚΑ: 11 ψηφία. Τα πρώτα 6 είναι ΗΗΜΜΕΕ και πρέπει να σχηματίζουν έγκυρη
 * ημερομηνία (χωρίς έλεγχο αιώνα). Το σύνολο των 11 ψηφίων περνά από Luhn.
 */
export function isValidAmka(value: string): boolean {
  if (!/^\d{11}$/.test(value)) return false;
  if (!isValidGreekDateDDMM(value.slice(0, 4))) return false;
  return passesLuhn(value);
}

/**
 * IBAN κατά ISO 13616 (γενικό, όχι μόνο GR): rearrange (4 πρώτοι χαρακτήρες
 * στο τέλος), A→10…Z→35, mod 97 === 1. Το mod γίνεται chunked (κλασικός
 * τρόπος) γιατί ο αριθμός δεν χωράει σε `Number`. Μήκος ελέγχεται μόνο για
 * GR (27 χαρακτήρες) — δεν έχουμε πλήρη πίνακα μηκών ανά χώρα.
 */
export function isValidIban(value: string): boolean {
  const cleaned = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(cleaned)) return false;
  if (cleaned.startsWith('GR') && cleaned.length !== 27) return false;

  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let numeric = '';
  for (const char of rearranged) {
    numeric += char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
  }

  let remainder = 0;
  for (let i = 0; i < numeric.length; i += 7) {
    remainder = Number(String(remainder) + numeric.slice(i, i + 7)) % 97;
  }
  return remainder === 1;
}

/**
 * Ταυτότητα: 1–2 γράμματα από το επιτρεπτό σύνολο + προαιρετικό κενό/παύλα +
 * 6 ψηφία. Δέχεται και λατινικά ομόγραφα μέσω `normalizeHomoglyphs` πάνω στο
 * candidate (ποτέ σε ολόκληρο κείμενο). Είναι το ΜΟΝΟ αναγνωριστικό χωρίς
 * checksum — εσκεμμένα μόνο έλεγχος σχήματος, καμία context/keyword λογική
 * εδώ (αυτή προστίθεται αλλού).
 */
const GREEK_ID_CARD_PATTERN = /^[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ]{1,2}[\s-]?\d{6}$/;

export function isValidGreekIdCard(value: string): boolean {
  return GREEK_ID_CARD_PATTERN.test(normalizeHomoglyphs(value));
}

/**
 * Κινητό: προαιρετικό `+30`/`0030`, προαιρετικό κενό, `69` + 8 ψηφία.
 * Χωρίς checksum — μόνο σχήμα.
 */
const GREEK_MOBILE_PATTERN = /^(\+30|0030)?\s?69\d{8}$/;

export function isGreekMobile(value: string): boolean {
  return GREEK_MOBILE_PATTERN.test(value);
}
