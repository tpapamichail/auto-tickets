import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { RedactionType } from '../../../src/common/text/redactor';
import { RuleOutcome } from '../../../src/classification/rules/rule-engine.service';

/**
 * Σώμα ρεαλιστικών (αλλά **κατασκευασμένων**) emails που κλειδώνει τη
 * συμπεριφορά `normalize → redact → rules` (T17).
 *
 * Κανένα πραγματικό δεδομένο πελάτη: όλες οι διευθύνσεις είναι σε
 * `example.com` / `*.example`, το IBAN και ο αριθμός κάρτας είναι γνωστές
 * δοκιμαστικές τιμές.
 *
 * Τα fixtures ζουν σε JSON ώστε να προστίθενται χωρίς άγγιγμα κώδικα, και
 * φορτώνονται με `readFileSync` (όχι `import`) επειδή το `tsconfig.json` δεν
 * έχει `resolveJsonModule` — έτσι το corpus δεν επιβάλλει αλλαγή στο global
 * tsconfig ούτε επηρεάζει το `nest build`.
 */

/** Έλεγχοι πάνω στο αποτέλεσμα του `normalize()`. Όλα προαιρετικά. */
export interface NormalizeExpectation {
  /** Ακριβές αναμενόμενο κείμενο, όταν αξίζει να κλειδωθεί χαρακτήρας-χαρακτήρα. */
  readonly text?: string;
  /** Υποσυμβολοσειρές που **πρέπει** να επιβιώσουν. */
  readonly contains?: readonly string[];
  /** Υποσυμβολοσειρές που **πρέπει** να έχουν κοπεί (quote chain, signature). */
  readonly notContains?: readonly string[];
  readonly wasTruncated?: boolean;
}

/** Έλεγχοι πάνω στο αποτέλεσμα του `redact()` του κανονικοποιημένου κειμένου. */
export interface RedactExpectation {
  /** Οι τύποι των hits, με τη σειρά που τους επιστρέφει ο redactor (κατά index). */
  readonly hitTypes: readonly RedactionType[];
  /** Υποσυμβολοσειρές που **δεν** επιτρέπεται να μείνουν στο redacted κείμενο. */
  readonly textNotContains?: readonly string[];
  /** Υποσυμβολοσειρές που πρέπει να μείνουν (context που δεν είναι μυστικό). */
  readonly textContains?: readonly string[];
}

export interface EmailFixtureExpectation {
  /** `null` → κανένας κανόνας δεν αποφάσισε, το μήνυμα πάει στο LLM (D5). */
  readonly outcome: RuleOutcome | null;
  readonly normalized?: NormalizeExpectation;
  readonly redaction?: RedactExpectation;
}

export interface EmailFixture {
  /** Περιγραφικό όνομα — μπαίνει στο μήνυμα αποτυχίας του test. */
  readonly name: string;
  /** Raw RFC822 header block· περνά από `parseHeaderBlock` όπως στην pipeline. */
  readonly headers: string;
  readonly from: string;
  readonly subject: string;
  readonly bodyHtml?: string;
  readonly bodyText?: string;
  readonly threadId?: string;
  /** Τι επιστρέφει το mock του `thread_ticket_map` — `undefined` → καμία αντιστοίχιση. */
  readonly threadTicketId?: string;
  /** Override του stub config μόνο όπου το fixture το χρειάζεται. */
  readonly config?: {
    readonly blockedDomains?: readonly string[];
    readonly dropSenders?: readonly string[];
  };
  readonly expected: EmailFixtureExpectation;
  /** Το αρχείο προέλευσης — το γεμίζει ο loader, για διάγνωση. */
  readonly file: string;
}

/**
 * Ρητό stub του `AppConfigService` για όλα τα fixtures: το corpus δεν
 * επιτρέπεται να εξαρτάται από το `.env` του μηχανήματος που τρέχει τα tests.
 */
export const FIXTURE_CONFIG = {
  blockedDomains: ['mailchimp.example', 'promo.example'],
  dropSenders: ['noreply@', 'no-reply@', 'mailer-daemon@', 'postmaster@'],
} as const;

/** Το `MAX_CONTENT_CHARS` των fixtures — ίδιο με το default του env schema. */
export const FIXTURE_MAX_CONTENT_CHARS = 6000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertShape(value: unknown, file: string): EmailFixture {
  if (!isRecord(value)) {
    throw new Error(`Fixture ${file}: το JSON δεν είναι αντικείμενο`);
  }
  for (const field of ['name', 'headers', 'from', 'subject']) {
    if (typeof value[field] !== 'string') {
      throw new Error(`Fixture ${file}: λείπει το πεδίο "${field}"`);
    }
  }
  if (value.bodyHtml === undefined && value.bodyText === undefined) {
    throw new Error(`Fixture ${file}: χρειάζεται bodyHtml ή bodyText`);
  }
  if (!isRecord(value.expected) || !('outcome' in value.expected)) {
    throw new Error(`Fixture ${file}: λείπει το expected.outcome`);
  }
  return { ...(value as unknown as EmailFixture), file };
}

/** Φορτώνει όλα τα `*.json` του φακέλου, με σταθερή σειρά κατά όνομα αρχείου. */
export function loadEmailFixtures(): EmailFixture[] {
  const dir = __dirname;
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) =>
      assertShape(JSON.parse(readFileSync(join(dir, file), 'utf8')), file),
    );
}

export const emailFixtures: EmailFixture[] = loadEmailFixtures();

/** Το σώμα του μηνύματος όπως φτάνει στο `normalize()` (HTML αν υπάρχει). */
export function fixtureBody(fixture: EmailFixture): string {
  return fixture.bodyHtml ?? fixture.bodyText ?? '';
}
