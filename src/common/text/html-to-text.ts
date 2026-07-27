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
