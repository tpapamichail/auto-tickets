/**
 * Καθαρισμός του **ονόματος** συνημμένου πριν μπει σε `FormData` προς το
 * Zoho Desk.
 *
 * Το filename έρχεται από email, άρα είναι untrusted όσο και το σώμα του:
 * ελέγχεται πλήρως από τον αποστολέα. Τρεις οι κίνδυνοι που κλείνουν εδώ:
 *
 * - **Header injection**: το `filename` γράφεται μέσα στο `Content-Disposition`
 *   κάθε multipart part. Ένα `CR`/`LF` στη μέση επιτρέπει σε κακόβουλο
 *   αποστολέα να «κλείσει» το part και να δηλώσει δικά του πεδία (π.χ.
 *   `isPublic`), κάνοντας δημόσιο ένα αρχείο που το θέλαμε εσωτερικό.
 * - **Path traversal**: `../../etc/passwd` — δεν γράφουμε εμείς στον δίσκο,
 *   αλλά το όνομα ταξιδεύει προς το Desk και από εκεί σε clients που ίσως
 *   γράφουν. Κρατάμε μόνο το τελευταίο τμήμα.
 * - **Κενό όνομα**: το `FormData` θα έστελνε part χωρίς filename και το Desk
 *   θα το απέρριπτε ή θα το αποθήκευε ανώνυμο.
 *
 * Ό,τι αφορά **πολιτική** (μέγιστο μέγεθος, επιτρεπτοί τύποι, τι γίνεται σε
 * απόρριψη) δεν ανήκει εδώ — ο client είναι μεταφορέας, όχι κριτής.
 *
 * Δίδυμο ύφους με το `common/text/sanitizer.ts`: ποτέ exception, πάντα
 * ασφαλές κείμενο· ένα επικίνδυνο όνομα καθαρίζεται, δεν ρίχνει το upload.
 */

/** Όνομα όταν δεν επιβιώνει τίποτα χρήσιμο από το αρχικό. */
export const ATTACHMENT_FILENAME_FALLBACK = 'attachment';

/**
 * Πρακτικό όριο μήκους. **Δεν** είναι επιβεβαιωμένο όριο του Desk — είναι το
 * κλασικό όριο ονόματος αρχείου (255 bytes σε ext4/APFS) με περιθώριο για
 * πολυβυτικούς χαρακτήρες, ώστε ένα ελληνικό όνομα στο όριο να μη σκάσει
 * downstream.
 */
export const ATTACHMENT_FILENAME_MAX_LENGTH = 200;

/** Control chars — κανένας δεν έχει θέση σε όνομα αρχείου. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Διαχωριστές διαδρομής, POSIX και Windows. */
const PATH_SEPARATORS = /[\\/]/;

/** Ονόματα που δεν δηλώνουν αρχείο αλλά κατάλογο. */
const DOT_SEGMENTS: ReadonlySet<string> = new Set(['.', '..']);

export function sanitizeAttachmentFilename(raw: string): string {
  // Πρώτα τα control chars: αλλιώς ένα `a\r\n/b` θα έχανε το `a` στο
  // σπάσιμο διαδρομής και το newline θα είχε ήδη κάνει τη ζημιά του.
  // Γίνονται κενό (όχι διαγραφή) ώστε να μη συγκολληθούν δύο τμήματα σε
  // ένα όνομα που δεν έστειλε κανείς.
  const withoutControls = raw.replace(CONTROL_CHARS, ' ');

  // Μόνο το τελευταίο τμήμα της διαδρομής — `../../etc/passwd` → `passwd`.
  const lastSegment = withoutControls.split(PATH_SEPARATORS).pop() ?? '';

  // Τα διπλά εισαγωγικά οριοθετούν το filename στο `Content-Disposition`.
  // Το `fetch` τα κωδικοποιεί ήδη, αλλά δεν εξαρτόμαστε από αυτό.
  const cleaned = lastSegment.replace(/"/g, '').replace(/\s+/g, ' ').trim();

  const trimmed = cleaned.slice(0, ATTACHMENT_FILENAME_MAX_LENGTH).trim();

  return trimmed === '' || DOT_SEGMENTS.has(trimmed)
    ? ATTACHMENT_FILENAME_FALLBACK
    : trimmed;
}
