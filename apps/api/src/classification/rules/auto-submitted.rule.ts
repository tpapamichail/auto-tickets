import { Decision } from '../../processing/pipeline.types';

type SkipOutcome = Extract<Decision, { kind: 'SKIP' }>;

/**
 * Κανόνας #1 (D5, D7) — αυτόματα μηνύματα: out-of-office, bounces, newsletters.
 *
 * Ο μόνος deterministic τρόπος να μη γεμίσει το Desk με auto-replies. Τα
 * headers **δεν** έρχονται από το `messages/view`· απαιτούν το raw RFC822 του
 * `GET /messages/{id}/originalmessage` (D7).
 */

/** Τιμές του `Precedence` που σημαίνουν «μαζικό / μη προσωπικό μήνυμα». */
const BULK_PRECEDENCE = new Set(['bulk', 'list', 'junk']);

/** Headers που η **παρουσία** τους και μόνο δηλώνει αυτόματο μήνυμα ή λίστα. */
const AUTO_HEADERS = ['x-autoreply', 'x-autorespond', 'list-id'] as const;

/**
 * Παρσάρει **μόνο** το header block ενός raw RFC822 μηνύματος (μέχρι την πρώτη
 * κενή γραμμή) σε `{ 'lowercase-name': 'value' }`.
 *
 * - Folded headers: γραμμή που ξεκινά με space/tab συνεχίζει την προηγούμενη
 *   (`Precedence:\n\tbulk` → `precedence: 'bulk'`).
 * - Τα ονόματα πάνε σε πεζά· οι τιμές μένουν ως έχουν (trimmed).
 * - Σε επανάληψη header κρατιέται η **πρώτη** εμφάνιση (η κοντινότερη στον
 *   αποστολέα· τα υπόλοιπα προστίθενται από relays).
 * - Γραμμές χωρίς `:` πριν από οποιοδήποτε έγκυρο header αγνοούνται.
 *
 * Ζει εδώ γιατί είναι λογική του κανόνα, αλλά **δεν** τον καλεί ο
 * `RuleEngineService`: το fetch stage (T22) το καλεί μία φορά και γεμίζει το
 * `PipelineContext.rawHeaders`, ώστε ο rule engine να μένει καθαρός.
 */
export function parseHeaderBlock(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let currentName: string | null = null;

  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) {
      break; // κενή γραμμή → τέλος headers, αρχή σώματος
    }

    if (/^[ \t]/.test(line)) {
      if (currentName !== null) {
        headers[currentName] = `${headers[currentName]} ${line.trim()}`.trim();
      }
      continue;
    }

    const separator = line.indexOf(':');
    if (separator <= 0) {
      currentName = null;
      continue;
    }

    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    currentName = name;
    if (!(name in headers)) {
      headers[name] = value;
    }
  }

  return headers;
}

/**
 * `SKIP / AUTO_SUBMITTED` όταν τα headers δηλώνουν αυτόματο μήνυμα.
 *
 * Προσοχή στο `Auto-Submitted`: **απουσία δεν σημαίνει «≠ no»** — σημαίνει
 * «δεν ξέρουμε», άρα το μήνυμα συνεχίζει. Μόνο ρητή παρουσία με τιμή
 * διαφορετική του `no` κόβει (RFC 3834).
 *
 * `headers === undefined` (απέτυχε το `getOriginalMessage`) → `null`: ένα
 * auto-reply που περνά στο LLM είναι φθηνό λάθος, ένα χαμένο αίτημα όχι.
 */
export function evaluateAutoSubmitted(
  headers: Record<string, string> | undefined,
): SkipOutcome | null {
  if (headers === undefined) {
    return null;
  }

  const autoSubmitted = headerValue(headers, 'auto-submitted');
  if (autoSubmitted !== null && firstToken(autoSubmitted) !== 'no') {
    return skip('auto-submitted');
  }

  const precedence = headerValue(headers, 'precedence');
  if (precedence !== null && BULK_PRECEDENCE.has(firstToken(precedence))) {
    return skip('precedence');
  }

  for (const header of AUTO_HEADERS) {
    if (headerValue(headers, header) !== null) {
      return skip(header);
    }
  }

  return null;
}

function skip(detail: string): SkipOutcome {
  return { kind: 'SKIP', reason: 'AUTO_SUBMITTED', detail };
}

/**
 * Τιμή header με κλειδί case-insensitive. Ο parser δίνει ήδη πεζά κλειδιά, αλλά
 * το `rawHeaders` μπορεί να γεμίσει και αλλού — δεν βασιζόμαστε σε αυτό.
 */
function headerValue(
  headers: Record<string, string>,
  name: string,
): string | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return value;
    }
  }
  return null;
}

/** Ό,τι προηγείται του `;` (π.χ. `auto-generated; owner-token=x`), σε πεζά. */
function firstToken(value: string): string {
  return value.split(';')[0].trim().toLowerCase();
}
