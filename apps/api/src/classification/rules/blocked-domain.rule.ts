import { matchesDomain } from '../../common/utils/domain-match';
import { Decision } from '../../processing/pipeline.types';

type SkipOutcome = Extract<Decision, { kind: 'SKIP' }>;

/**
 * Κανόνας #4 (D5) — domain σε `BLOCKED_DOMAINS`, **subdomain-aware**:
 * το `mailchimp.com` πιάνει και το `bounce.mailchimp.com`, αλλά ποτέ το
 * `notmailchimp.com` (δες `common/utils/domain-match.ts`).
 *
 * Κενή λίστα → κανένα μήνυμα δεν μπλοκάρεται (το default του env είναι κενό).
 */
export function evaluateBlockedDomain(
  fromAddress: string,
  blockedDomains: readonly string[],
): SkipOutcome | null {
  for (const pattern of blockedDomains) {
    if (matchesDomain(fromAddress, pattern)) {
      return {
        kind: 'SKIP',
        reason: 'BLOCKED_DOMAIN',
        detail: pattern.trim().toLowerCase(),
      };
    }
  }

  return null;
}
