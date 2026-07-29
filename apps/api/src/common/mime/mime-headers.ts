/**
 * Parsing headers ενός MIME part: raw headers block → map, και
 * `Content-Type`/`Content-Disposition` value+params. Pure, καμία εξάρτηση.
 *
 * Λογική προσαρμοσμένη από το `scripts/zoho-attachments-probe.mjs`
 * (`parseMimeHeaders`/`parseHeaderParams`) — ήδη δοκιμασμένη πάνω σε
 * πραγματικό RFC822 μήνυμα 1,82MB με nested multipart. Βλ. σχόλιο
 * απόφασης στο extract-attachments.ts.
 */

export interface HeaderParams {
  readonly value: string;
  readonly params: Readonly<Record<string, string>>;
}

/**
 * Headers block → `{ name: value }` με πεζά ονόματα. Διπλώνει συνέχειες
 * πολλαπλών γραμμών (RFC 822 folding: γραμμή που ξεκινά με whitespace).
 */
export function parseMimeHeaders(headerBlock: string): Record<string, string> {
  const lines = headerBlock.split(/\r\n|\n/);
  const headers: Record<string, string> = {};
  let lastKey: string | null = null;

  for (const line of lines) {
    if (/^[ \t]/.test(line) && lastKey) {
      headers[lastKey] += ` ${line.trim()}`;
      continue;
    }
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    headers[key] = m[2].trim();
    lastKey = key;
  }
  return headers;
}

/**
 * `Content-Type: text/plain; charset=utf-8` → `{ value: 'text/plain',
 * params: { charset: 'utf-8' } }`. Το `value` πάντα πεζά· τα quotes γύρω
 * από param values αφαιρούνται.
 */
export function parseHeaderParams(raw: string | undefined): HeaderParams {
  if (!raw) return { value: '', params: {} };

  const parts = raw.split(';').map((s) => s.trim());
  const value = parts[0].toLowerCase();
  const params: Record<string, string> = {};

  for (const p of parts.slice(1)) {
    const m = /^([^=]+)=(.*)$/.exec(p);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    params[m[1].trim().toLowerCase()] = v;
  }
  return { value, params };
}
