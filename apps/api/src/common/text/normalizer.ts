import { htmlToText } from './html-to-text';
import { stripQuotedReply } from './quote-stripper';
import { stripSignature } from './signature-stripper';

export interface NormalizedText {
  text: string;
  wasTruncated: boolean;
}

/**
 * Ορχηστρώνει html-to-text → quote-stripper → signature-stripper και κόβει
 * σε maxChars κρατώντας την αρχή του μηνύματος.
 */
export function normalize(input: string, maxChars: number): NormalizedText {
  const plain = htmlToText(input);
  const withoutQuote = stripQuotedReply(plain);
  const withoutSignature = stripSignature(withoutQuote);
  const trimmed = withoutSignature.trim();

  if (trimmed.length <= maxChars) {
    return { text: trimmed, wasTruncated: false };
  }

  return { text: trimmed.slice(0, maxChars), wasTruncated: true };
}
