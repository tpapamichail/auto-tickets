import { parseMimeHeaders, parseHeaderParams } from './mime-headers';
import { decodeBase64, decodeQuotedPrintable, decodeRfc2047 } from './decode';

/**
 * Βγάζει συνημμένα και inline εικόνες από raw RFC822 email ως
 * αποκωδικοποιημένα bytes. Pure module — καμία δικτυακή κλήση.
 */

export interface ExtractedPart {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly disposition: 'inline' | 'attachment';
  readonly contentId?: string;
}

export type SkipReason =
  'unknown-encoding' | 'decode-error' | 'unparsable-part';

export interface SkippedPart {
  readonly reason: SkipReason;
  readonly contentType: string;
  readonly filename?: string;
  readonly transferEncoding?: string;
  readonly detail?: string;
}

export interface ExtractionResult {
  readonly parts: readonly ExtractedPart[];
  readonly skipped: readonly SkippedPart[];
}

const EXTENSION_BY_CONTENT_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/html': 'html',
  'application/octet-stream': 'bin',
};

/** Σπάει raw MIME part σε headers-block/body στην πρώτη κενή γραμμή. */
function splitHeadersBody(raw: string): { headerBlock: string; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return { headerBlock: raw, body: '' };
  return {
    headerBlock: raw.slice(0, m.index),
    body: raw.slice(m.index + m[0].length),
  };
}

/**
 * Χωρίζει multipart body στα raw κείμενα των parts, με βάση το boundary.
 * Ανεκτικό σε κομμένο/ελλιπές MIME: αν λείπει το closing `--boundary--`,
 * επιστρέφει ό,τι parts πρόλαβε να βρει — δεν πετάει exception.
 */
function splitMultipartParts(body: string, boundary: string): string[] {
  const delim = `--${boundary}`;
  const segments = body.split(delim);
  const partsRaw = segments.slice(1); // το πρώτο segment είναι preamble
  const parts: string[] = [];
  for (let seg of partsRaw) {
    if (seg.startsWith('--')) break; // φτάσαμε στο τελικό "--boundary--"
    seg = seg.replace(/^\r?\n/, '');
    if (!seg.trim()) continue;
    parts.push(seg);
  }
  return parts;
}

function stripAngleBrackets(value: string): string {
  return value.replace(/^</, '').replace(/>$/, '');
}

function extensionFor(contentType: string): string {
  const known = EXTENSION_BY_CONTENT_TYPE[contentType];
  if (known) return known;
  const subtype = contentType.split('/')[1] ?? 'bin';
  const cleaned = subtype.replace(/^x-/, '').replace(/[^a-z0-9]/gi, '');
  return cleaned || 'bin';
}

class UnknownEncodingError extends Error {}

/** Αποκωδικοποιεί το σώμα ενός leaf part στο κατάλληλο encoding. Πετάει
 * `UnknownEncodingError` για encodings που δεν αναγνωρίζουμε — ο caller
 * το μετατρέπει σε skipped entry, ποτέ σε σιωπηλή απόρριψη. */
function decodeBody(body: string, transferEncoding: string | null): Uint8Array {
  const enc = transferEncoding ?? '7bit';
  switch (enc) {
    case 'base64':
      return decodeBase64(body);
    case 'quoted-printable':
      return decodeQuotedPrintable(body);
    case '7bit':
    case '8bit':
    case 'binary': {
      const bytes = new Uint8Array(body.length);
      for (let i = 0; i < body.length; i++) {
        bytes[i] = body.charCodeAt(i) & 0xff;
      }
      return bytes;
    }
    default:
      throw new UnknownEncodingError(enc);
  }
}

export function extractAttachments(rfc822: string): ExtractionResult {
  const parts: ExtractedPart[] = [];
  const skipped: SkippedPart[] = [];
  let fallbackCounter = 0;

  function nextFallbackName(contentType: string): string {
    fallbackCounter += 1;
    return `attachment-${fallbackCounter}.${extensionFor(contentType)}`;
  }

  function walk(raw: string): void {
    const { headerBlock, body } = splitHeadersBody(raw);
    const headers = parseMimeHeaders(headerBlock);

    const ct = parseHeaderParams(headers['content-type'] || 'text/plain');
    const cd = parseHeaderParams(headers['content-disposition']);
    const transferEncoding =
      (headers['content-transfer-encoding'] || '').toLowerCase() || null;
    const contentIdRaw = headers['content-id'];
    const contentId = contentIdRaw
      ? stripAngleBrackets(contentIdRaw)
      : undefined;

    if (ct.value.startsWith('multipart/')) {
      if (!ct.params.boundary) {
        // multipart χωρίς boundary είναι δομικά σπασμένο — δεν το προσπερνάμε
        // σιωπηλά, το καταγράφουμε ρητά ώστε ο caller να το μάθει.
        skipped.push({ reason: 'unparsable-part', contentType: ct.value });
        return;
      }
      for (const child of splitMultipartParts(body, ct.params.boundary)) {
        walk(child);
      }
      return;
    }

    const filenameRaw = cd.params.filename ?? ct.params.name;
    // Και τα κανονικά attachments έχουν συχνά Content-ID — η διάκριση
    // inline/attachment γίνεται ΜΟΝΟ από το Content-Disposition, ποτέ από
    // την παρουσία Content-ID.
    const isInline = cd.value === 'inline';
    const isAttachmentLike =
      cd.value === 'attachment' || (!!filenameRaw && !isInline);

    // Το κυρίως σώμα είναι text/* χωρίς filename — και **δεν** αρκεί η
    // απουσία `Content-Disposition` για να το αναγνωρίσουμε: πολλοί mail
    // clients σημαίνουν ρητά τα text parts ως `inline`. Χωρίς αυτόν τον
    // έλεγχο το ίδιο το κείμενο του μηνύματος θα ανέβαινε ως αρχείο
    // (`attachment-1.txt`) δίπλα στα πραγματικά συνημμένα.
    //
    // Ρητό `Content-Disposition: attachment` υπερισχύει: ένα .txt σταλμένο
    // ως συνημμένο χωρίς filename παραμένει συνημμένο.
    const isBodyText =
      ct.value.startsWith('text/') && !filenameRaw && cd.value !== 'attachment';

    if (isBodyText || (!isInline && !isAttachmentLike)) {
      // Κύριο σώμα — δεν είναι attachment, παραλείπεται σιωπηλά
      // (αναμενόμενο, όχι bug).
      return;
    }

    const disposition: 'inline' | 'attachment' = isInline
      ? 'inline'
      : 'attachment';
    const filename = filenameRaw
      ? decodeRfc2047(filenameRaw)
      : nextFallbackName(ct.value);

    // Η boundary delimiter line είναι πάντα προηγούμενη από CRLF (RFC 2046
    // §5.1) — αυτό το τελευταίο CRLF είναι μέρος του delimiter, όχι
    // περιεχόμενο του part, οπότε αφαιρείται πριν την αποκωδικοποίηση.
    const bodyForDecode = body.replace(/\r?\n$/, '');

    let bytes: Uint8Array;
    try {
      bytes = decodeBody(bodyForDecode, transferEncoding);
    } catch (e) {
      skipped.push({
        reason:
          e instanceof UnknownEncodingError
            ? 'unknown-encoding'
            : 'decode-error',
        contentType: ct.value,
        filename,
        transferEncoding: transferEncoding ?? undefined,
        detail: e instanceof Error ? e.message : undefined,
      });
      return;
    }

    parts.push({
      filename,
      contentType: ct.value,
      bytes,
      disposition,
      contentId,
    });
  }

  walk(rfc822);
  return { parts, skipped };
}
