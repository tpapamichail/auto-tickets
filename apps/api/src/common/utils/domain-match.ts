/**
 * Subdomain-aware ταίριασμα domain για τον rule engine (`BLOCKED_DOMAINS`, D5).
 *
 * Ο απλός `endsWith()` είναι **λάθος** και επικίνδυνος: το `notmailchimp.com`
 * τελειώνει σε `mailchimp.com` χωρίς να ανήκει σε αυτό. Το ταίριασμα γίνεται
 * πάντα σε όριο τελείας: ή ακριβές domain, ή γνήσιο subdomain (`.pattern`).
 */

/**
 * Κανονικοποιεί μια διεύθυνση αποστολέα: πεζά, χωρίς κενά, χωρίς display name.
 *
 * Το `MailMessageSummary.fromAddress` (T15) φτάνει ήδη κανονικοποιημένο — αυτό
 * εδώ είναι δεύτερη γραμμή άμυνας ώστε ένα `"Όνομα" <x@y.com>` που θα ξέφευγε
 * από τον client να μη μετατρέψει έναν κανόνα SKIP σε σιωπηλό no-op (ή το
 * αντίστροφο). Επιστρέφει `null` όταν δεν προκύπτει διεύθυνση.
 */
export function extractEmailAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const angled = /<([^<>]*)>\s*$/.exec(trimmed);
  const candidate = (angled ? angled[1] : trimmed).trim().toLowerCase();

  if (candidate.length === 0 || !candidate.includes('@')) {
    return null;
  }

  return candidate;
}

/**
 * Το domain μιας διεύθυνσης, πεζά και χωρίς trailing dot (`example.com.` →
 * `example.com`). Το τμήμα μετά το **τελευταίο** `@`, ώστε ένα quoted local
 * part που περιέχει `@` να μη μπερδεύει το αποτέλεσμα.
 */
export function extractDomain(raw: string): string | null {
  const address = extractEmailAddress(raw);
  if (address === null) {
    return null;
  }

  const domain = normalizeDomain(address.slice(address.lastIndexOf('@') + 1));
  return domain.length === 0 ? null : domain;
}

/**
 * Ταιριάζει η διεύθυνση με το `pattern`; Ακριβές domain **ή** γνήσιο subdomain.
 *
 * - `mailchimp.com` ↔ `mailchimp.com` → true
 * - `bounce.mailchimp.com`, `a.b.mailchimp.com` → true
 * - `notmailchimp.com`, `mailchimp.company` → **false**
 *
 * Κενή/άκυρη διεύθυνση ή κενό pattern → `false` (ποτέ SKIP από αβεβαιότητα).
 */
export function matchesDomain(address: string, pattern: string): boolean {
  const domain = extractDomain(address);
  if (domain === null) {
    return false;
  }

  const target = normalizeDomain(pattern);
  if (target.length === 0) {
    return false;
  }

  return domain === target || domain.endsWith(`.${target}`);
}

/** True αν η διεύθυνση ταιριάζει με **οποιοδήποτε** pattern. Κενή λίστα → false. */
export function matchesAnyDomain(
  address: string,
  patterns: readonly string[],
): boolean {
  return patterns.some((pattern) => matchesDomain(address, pattern));
}

/**
 * Πεζά, χωρίς κενά, χωρίς leading dot (`.example.com` γράφεται συχνά έτσι στα
 * blocklists και σημαίνει το ίδιο) και χωρίς trailing dot του FQDN.
 */
function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}
