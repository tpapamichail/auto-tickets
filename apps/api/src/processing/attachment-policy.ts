import type {
  ExtractedPart,
  ExtractionResult,
} from '../common/mime/extract-attachments';
import { sanitizeAttachmentFilename } from '../zoho/desk/attachment-filename';

/**
 * **Η πολιτική συνημμένων** — τι μεταφέρεται από το email στο ticket και τι
 * όχι. Pure module: καμία κλήση, καμία εξάρτηση από Nest· ο `act` stage το
 * καλεί και εκτελεί την απόφασή του.
 *
 * Ζει εδώ και όχι στον `ZohoDeskClient` επειδή ο client είναι **μεταφορέας,
 * όχι κριτής** (δες `zoho-desk.client.ts`: «καμία πολιτική για μέγεθος,
 * επιτρεπτούς τύπους ή τι γίνεται σε αποτυχία»), και όχι μέσα στο
 * `common/mime/extract-attachments.ts` επειδή εκείνο είναι parser του MIME —
 * ξέρει τι *υπάρχει* στο μήνυμα, όχι τι *επιτρέπεται* σε ένα ticket.
 *
 * Ο κανόνας που το διέπει είναι ο ίδιος με όλο το έργο: **ποτέ σιωπηλή
 * απόρριψη**. Κάθε αρχείο που δεν περνά επιστρέφεται στη λίστα `rejected` με
 * τον λόγο του, και ο caller είναι υποχρεωμένος να το γράψει στο ίδιο το
 * ticket (δες {@link buildAttachmentNotice}). Ένα αρχείο που χάθηκε χωρίς να
 * το ξέρει κανείς είναι ακριβώς η αποτυχία που ο κανόνας αποκλείει.
 */

/**
 * Ανώτατο μέγεθος **ανά αρχείο**, σε αποκωδικοποιημένα bytes.
 *
 * **Δεν** είναι το όριο του Zoho Desk: το πραγματικό όριο του API παραμένει
 * **ανεπιβεβαίωτο** (το ζωντανό probe ανέβασε 48 bytes — δες
 * `zoho/desk/dto/attachment.dto.ts`). Είναι δικό μας όριο, διαλεγμένο ώστε ένα
 * τυπικό συνημμένο email να περνά ολόκληρο: τα bytes ζουν στη μνήμη του worker
 * μέχρι να ανέβουν, οπότε το όριο προστατεύει και τη διεργασία, όχι μόνο το Desk.
 */
export const ATTACHMENT_MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Ανώτατο **άθροισμα** μεγεθών ανά ticket. Χωρίς αυτό, δέκα αρχεία στο όριο
 * του ενός θα έδιναν 100 MB σε ένα ticket και ισάριθμα megabytes στη μνήμη.
 * Επίσης ανεπιβεβαίωτο ως όριο του Desk — δικό μας.
 */
export const ATTACHMENT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;

/** Ανώτατο **πλήθος** αρχείων ανά ticket — ένα upload ανά αρχείο, άρα και όριο κλήσεων. */
export const ATTACHMENT_MAX_COUNT = 10;

/**
 * Λευκή λίστα τύπων. Είναι **λευκή** και όχι μαύρη επίτηδες: χωρίς `.zip` και
 * χωρίς εκτελέσιμα, γιατί δεν γινόμαστε αγωγός για περιεχόμενο που δεν μπορεί
 * να επιθεωρηθεί — ένα αρχείο που ο agent δεν μπορεί να δει πριν το ανοίξει
 * είναι ρίσκο που δεν αναλαμβάνει το ticketing σύστημα. Ό,τι κόβεται εδώ
 * **αναφέρεται** στο ticket· ο πελάτης δεν έχασε τίποτα σιωπηλά, το πρωτότυπο
 * email μένει στο Zoho Mail.
 */
export const ALLOWED_ATTACHMENT_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  // Office — OOXML και legacy binary.
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
]);

/** Όνομα για part που δεν αποκωδικοποιήθηκε και δεν είχε καν filename. */
const UNNAMED_PART = '(αρχείο χωρίς όνομα)';

export type AttachmentRejectionReason =
  /** Πάνω από το {@link ATTACHMENT_MAX_FILE_BYTES}. */
  | 'TOO_LARGE'
  /** Εκτός {@link ALLOWED_ATTACHMENT_CONTENT_TYPES}. */
  | 'TYPE_NOT_ALLOWED'
  /** Πάνω από το {@link ATTACHMENT_MAX_COUNT}. */
  | 'TOO_MANY'
  /** Χωράει μόνο του, αλλά όχι μαζί με τα προηγούμενα. */
  | 'TOTAL_TOO_LARGE'
  /** Το `skipped` του extractor: unknown-encoding / decode-error / unparsable. */
  | 'UNDECODABLE';

export interface AcceptedAttachment {
  /** Ήδη περασμένο από τον `sanitizeAttachmentFilename`. */
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export interface RejectedAttachment {
  readonly filename: string;
  readonly reason: AttachmentRejectionReason;
  /** Μόνο όταν το μέγεθος είναι μέρος της εξήγησης. */
  readonly sizeBytes?: number;
  /** Μόνο στο `TYPE_NOT_ALLOWED`, ώστε ο agent να ξέρει τι ήταν. */
  readonly contentType?: string;
}

export interface AttachmentPolicyResult {
  readonly accepted: readonly AcceptedAttachment[];
  readonly rejected: readonly RejectedAttachment[];
}

/**
 * Εφαρμόζει την πολιτική πάνω στο αποτέλεσμα του `extractAttachments`.
 *
 * Η σειρά των ελέγχων ανά αρχείο είναι σκόπιμη — από τον πιο κατηγορηματικό
 * λόγο προς τον πιο συγκυριακό: τύπος, μέγεθος αρχείου, πλήθος, άθροισμα.
 * Έτσι ένα `.zip` 50 MB αναφέρεται ως «τύπος εκτός λίστας» (που ισχύει πάντα)
 * και όχι ως «δεν χώρεσε» (που θα άφηνε να εννοηθεί ότι με λιγότερα αρχεία θα
 * περνούσε).
 *
 * Τα αρχεία εξετάζονται με τη σειρά που εμφανίζονται στο μήνυμα: όταν κάτι
 * πρέπει να κοπεί, κόβονται τα τελευταία. Καμία «έξυπνη» ταξινόμηση κατά
 * μέγεθος — ο πελάτης έγραψε το κείμενό του με τη σειρά των αρχείων στο μυαλό
 * του, και η αναφορά είναι ούτως ή άλλως ρητή.
 */
export function applyAttachmentPolicy(
  extraction: ExtractionResult,
): AttachmentPolicyResult {
  const accepted: AcceptedAttachment[] = [];
  const rejected: RejectedAttachment[] = [];
  let totalBytes = 0;

  for (const part of extraction.parts) {
    const filename = sanitizeAttachmentFilename(part.filename);
    const contentType = normalizeContentType(part.contentType);
    const sizeBytes = part.bytes.length;

    if (!ALLOWED_ATTACHMENT_CONTENT_TYPES.has(contentType)) {
      rejected.push({ filename, reason: 'TYPE_NOT_ALLOWED', contentType });
      continue;
    }

    if (sizeBytes > ATTACHMENT_MAX_FILE_BYTES) {
      rejected.push({ filename, reason: 'TOO_LARGE', sizeBytes });
      continue;
    }

    if (accepted.length >= ATTACHMENT_MAX_COUNT) {
      rejected.push({ filename, reason: 'TOO_MANY' });
      continue;
    }

    if (totalBytes + sizeBytes > ATTACHMENT_MAX_TOTAL_BYTES) {
      rejected.push({ filename, reason: 'TOTAL_TOO_LARGE', sizeBytes });
      continue;
    }

    totalBytes += sizeBytes;
    accepted.push(toUpload(part, filename, contentType));
  }

  // Ό,τι δεν κατάφερε να αποκωδικοποιήσει ο parser είναι κι αυτό «αρχείο που
  // δεν μεταφέρθηκε» — μπαίνει στην ίδια λίστα ώστε να μη χρειάζεται ο caller
  // δεύτερο μονοπάτι για να μη σωπάσει.
  for (const skipped of extraction.skipped) {
    rejected.push({
      filename:
        skipped.filename === undefined || skipped.filename.trim() === ''
          ? UNNAMED_PART
          : sanitizeAttachmentFilename(skipped.filename),
      reason: 'UNDECODABLE',
    });
  }

  return { accepted, rejected };
}

function toUpload(
  part: ExtractedPart,
  filename: string,
  contentType: string,
): AcceptedAttachment {
  return { filename, contentType, bytes: part.bytes };
}

/** Το `extractAttachments` δίνει ήδη πεζά, αλλά η πολιτική δεν το προϋποθέτει. */
function normalizeContentType(raw: string): string {
  return raw.trim().toLowerCase();
}

export interface AttachmentNoticeInput {
  /** Πόσα αρχεία πάνε προς ανέβασμα (η απόφαση είναι ήδη ειλημμένη). */
  readonly attaching: number;
  readonly rejected: readonly RejectedAttachment[];
  /** Το `getOriginalMessage` απέτυχε — δεν ξέρουμε καν αν υπήρχαν αρχεία. */
  readonly fetchFailed: boolean;
}

/**
 * Η ενότητα που μπαίνει **στο τέλος του description** του ticket (ή του
 * σχολίου, στο `APPEND_TO_TICKET`) — σε **plain text**: ο caller την ενώνει με
 * το σώμα και περνά το σύνολο μία φορά από τον `textToHtml`, ώστε ένα filename
 * με `<script>` να φύγει ως κείμενο και όχι ως markup.
 *
 * Επιστρέφει **κενό string** όταν δεν υπάρχει τίποτα να ειπωθεί. Ένα email
 * χωρίς αρχεία δεν αποκτά ενότητα «Συνημμένα: κανένα» — θόρυβος σε κάθε ticket
 * για να καλυφθεί μια περίπτωση που ήδη φαίνεται από την απουσία συνημμένων.
 *
 * Η διατύπωση για όσα ανεβαίνουν είναι «επισυνάπτονται», σε ενεστώτα:
 * το κείμενο γράφεται **πριν** ολοκληρωθούν τα uploads (το ticket πρέπει να
 * υπάρχει για να δεχτεί αρχεία), οπότε ένα «μεταφέρθηκαν» θα ήταν ισχυρισμός
 * που δεν έχει ακόμη επαληθευτεί. Αν κάποιο τελικά αποτύχει, το διορθώνει
 * ρητά το {@link buildUploadFailureNotice} με δεύτερο σχόλιο.
 */
export function buildAttachmentNotice(input: AttachmentNoticeInput): string {
  const lines: string[] = [];

  if (input.fetchFailed) {
    lines.push(
      'Συνημμένα: το πρωτότυπο μήνυμα δεν ανακτήθηκε — αν το email είχε ' +
        'αρχεία, δείτε το πρωτότυπο στο Zoho Mail.',
    );
  } else if (input.attaching === 1) {
    lines.push('Συνημμένα: 1 αρχείο επισυνάπτεται στο ticket.');
  } else if (input.attaching > 1) {
    lines.push(
      `Συνημμένα: ${input.attaching} αρχεία επισυνάπτονται στο ticket.`,
    );
  }

  if (input.rejected.length > 0) {
    const items = input.rejected
      .map((item) => `${item.filename} (${explain(item)})`)
      .join(', ');
    lines.push(`Δεν μεταφέρθηκαν: ${items}.`);
  }

  return lines.join('\n');
}

function explain(item: RejectedAttachment): string {
  switch (item.reason) {
    case 'TOO_LARGE':
      return (
        `${formatBytes(item.sizeBytes)} — πάνω από το όριο των ` +
        `${formatBytes(ATTACHMENT_MAX_FILE_BYTES)}`
      );
    case 'TYPE_NOT_ALLOWED':
      return `τύπος αρχείου εκτός λίστας: ${item.contentType ?? 'άγνωστος'}`;
    case 'TOO_MANY':
      return `πάνω από το όριο των ${ATTACHMENT_MAX_COUNT} αρχείων ανά ticket`;
    case 'TOTAL_TOO_LARGE':
      return (
        `${formatBytes(item.sizeBytes)} — το σύνολο ξεπερνά το όριο των ` +
        `${formatBytes(ATTACHMENT_MAX_TOTAL_BYTES)} ανά ticket`
      );
    case 'UNDECODABLE':
      return 'δεν αποκωδικοποιήθηκε από το πρωτότυπο μήνυμα';
  }
}

/**
 * Το σχόλιο που **διορθώνει** το description όταν ένα ανέβασμα απέτυχε αφού
 * το ticket είχε ήδη γραφτεί. Χωρίς αυτό, το ticket θα έλεγε ότι το αρχείο
 * επισυνάπτεται και κανείς δεν θα μάθαινε ποτέ ότι λείπει.
 */
export function buildUploadFailureNotice(filenames: readonly string[]): string {
  if (filenames.length === 0) {
    return '';
  }

  return (
    `Προσοχή: ${filenames.length === 1 ? 'το παρακάτω αρχείο δεν ανέβηκε' : `τα παρακάτω ${filenames.length} αρχεία δεν ανέβηκαν`} ` +
    `τελικά, παρότι αναφέρονται ως συνημμένα: ${filenames.join(', ')}. ` +
    'Το πρωτότυπο email με τα αρχεία του βρίσκεται στο Zoho Mail.'
  );
}

/** Μεγέθη σε ανθρώπινη μορφή, με ελληνική υποδιαστολή. Ποτέ περιεχόμενο. */
function formatBytes(size: number | undefined): string {
  if (size === undefined) {
    return 'άγνωστο μέγεθος';
  }

  if (size < 1024) {
    return `${size} bytes`;
  }

  const inMb = size / (1024 * 1024);
  return inMb >= 1 ? `${decimal(inMb)} MB` : `${decimal(size / 1024)} KB`;
}

function decimal(value: number): string {
  const fixed = value.toFixed(1);
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed.replace('.', ',');
}
