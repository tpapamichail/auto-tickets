/**
 * Αποκωδικοποίηση MIME content-transfer-encoding σε bytes.
 * Pure — καμία εξάρτηση εκτός Buffer (Node runtime).
 */

/**
 * base64 → bytes. Ανεκτικό σε line-wrapping (CRLF/LF κάθε 76 chars): το
 * `Buffer.from(str, 'base64')` του Node αγνοεί whitespace/newlines μέσα
 * στο base64 alphabet, οπότε δεν χρειάζεται pre-strip.
 */
export function decodeBase64(text: string): Uint8Array {
  const buf = Buffer.from(text, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * quoted-printable → bytes. Αφαιρεί πρώτα τα soft line breaks (`=\r\n` /
 * `=\n`, RFC 2045 §6.7 rule 5) — δεν αντιπροσωπεύουν byte, απλώς ενώνουν
 * τη λογική γραμμή. Μετά αποκωδικοποιεί τα `=XX` hex escapes. Ό,τι άλλο
 * χαρακτήρας περνά ως το byte του (η QP κωδικοποίηση είναι εξ ορισμού
 * 7-bit ASCII safe εκτός των escaped bytes).
 */
export function decodeQuotedPrintable(text: string): Uint8Array {
  const withoutSoftBreaks = text.replace(/=\r\n/g, '').replace(/=\n/g, '');

  const bytes: number[] = [];
  for (let i = 0; i < withoutSoftBreaks.length; i++) {
    const ch = withoutSoftBreaks[i];
    if (ch === '=' && i + 2 < withoutSoftBreaks.length) {
      const hex = withoutSoftBreaks.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
  }
  return new Uint8Array(bytes);
}

const RFC2047_WORD = /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g;

/**
 * RFC 2047 encoded-word decoding για filenames/headers
 * (`=?UTF-8?B?...?=` / `=?UTF-8?Q?...?=`). Αν δεν υπάρχει κανένα
 * encoded-word στο string, επιστρέφει το raw string αμετάβλητο.
 */
export function decodeRfc2047(text: string): string {
  if (!RFC2047_WORD.test(text)) return text;
  RFC2047_WORD.lastIndex = 0;

  return text.replace(
    RFC2047_WORD,
    (_match, charset: string, encoding: string, encoded: string) => {
      const bytes =
        encoding.toUpperCase() === 'B'
          ? decodeBase64(encoded)
          : decodeQuotedPrintableWord(encoded);
      try {
        return new TextDecoder(charset.toLowerCase()).decode(bytes);
      } catch {
        // Άγνωστο/μη υποστηριζόμενο charset — καλύτερα raw UTF-8 παρά exception.
        return Buffer.from(bytes).toString('utf8');
      }
    },
  );
}

/** Q-encoding μέσα σε RFC 2047 word: `_` είναι space (διαφορά από body QP). */
function decodeQuotedPrintableWord(encoded: string): Uint8Array {
  return decodeQuotedPrintable(encoded.replace(/_/g, ' '));
}
