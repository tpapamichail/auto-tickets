import { extractEmailAddress } from '../../common/utils/domain-match';
import { Decision } from '../../processing/pipeline.types';

type SkipOutcome = Extract<Decision, { kind: 'SKIP' }>;

/**
 * Κανόνας #2 (D5) — αποστολείς που δεν διαβάζονται ποτέ από άνθρωπο
 * (`noreply@`, `mailer-daemon@`, `postmaster@`).
 *
 * **Σημασιολογία του ταιριάσματος:** το pattern συγκρίνεται ως *prefix της
 * πλήρους διεύθυνσης* σε πεζά. Άρα το `@` που φέρουν τα defaults του
 * `DROP_SENDERS` λειτουργεί ως **άγκυρα τέλους του local part**:
 *
 * | pattern | `noreply@x.com` | `noreply-team@x.com` |
 * |---|---|---|
 * | `noreply@` | ✅ | ❌ |
 * | `noreply`  | ✅ | ✅ |
 *
 * Γιατί έτσι: το `SKIP` πετά σιωπηλά ένα αίτημα, οπότε η προεπιλογή πρέπει να
 * είναι στενή. Το `noreply-team@` είναι πιθανό alias ομάδας που *διαβάζεται*,
 * και το να το κόψουμε επειδή αρχίζει από «noreply» είναι ακριβώς το false
 * negative που η προδιαγραφή απαγορεύει. Όποιος θέλει το ευρύ ταίριασμα το
 * γράφει ρητά χωρίς `@` στο env — η μορφή του pattern είναι η δήλωση προθέσεων.
 */
export function evaluateDropSender(
  fromAddress: string,
  dropSenders: readonly string[],
): SkipOutcome | null {
  const address = extractEmailAddress(fromAddress);
  if (address === null) {
    return null;
  }

  for (const pattern of dropSenders) {
    const normalized = pattern.trim().toLowerCase();
    if (normalized.length > 0 && address.startsWith(normalized)) {
      return { kind: 'SKIP', reason: 'DROP_SENDER', detail: normalized };
    }
  }

  return null;
}
