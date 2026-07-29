/**
 * Το κλειδί νήματος ενός μηνύματος, από τα RFC 5322 headers.
 *
 * Το Zoho Mail **δεν δίνει threadId** — ούτε στο `messages/view`, ούτε στο
 * message details, και το `threadView=true` απορρίπτεται με
 * `EXTRA_PARAM_FOUND` (επιβεβαιωμένο ζωντανά, 2026-07-28). Το νήμα προκύπτει
 * όπως σε κάθε mail client:
 *
 * 1. `References` — **το πρώτο** id, δηλαδή η ρίζα του νήματος. Όλα τα
 *    μηνύματα μιας συζήτησης το μοιράζονται, οπότε είναι το μόνο σταθερό
 *    κλειδί· το τελευταίο id αλλάζει σε κάθε απάντηση.
 * 2. `In-Reply-To` — απάντηση σε μήνυμα που δεν έχτισε `References`.
 * 3. `Message-ID` — το μήνυμα ξεκινά το νήμα.
 * 4. Το `messageId` του Zoho — δεν βρέθηκε κανένας header (σπασμένο email, ή
 *    το `originalmessage` δεν ανακτήθηκε).
 *
 * Το fallback κρατά κάθε τέτοιο μήνυμα σε **δικό του** νήμα. Το χειρότερο που
 * μπορεί να συμβεί είναι νέο ticket αντί για append — ποτέ σιωπηλή συγχώνευση
 * άσχετων συζητήσεων, που θα ήταν μη αναστρέψιμη.
 */
export function threadKeyFromHeaders(
  headers: Record<string, string> | undefined,
  zohoMessageId: string,
): string {
  const first = firstMessageId(headers?.['references']);
  if (first !== null) {
    return first;
  }

  const inReplyTo = firstMessageId(headers?.['in-reply-to']);
  if (inReplyTo !== null) {
    return inReplyTo;
  }

  const own = firstMessageId(headers?.['message-id']);
  if (own !== null) {
    return own;
  }

  return zohoMessageId;
}

/**
 * Το πρώτο message id μιας τιμής header, χωρίς `<>`. Τα `References` είναι
 * λίστα χωρισμένη με κενά· τα υπόλοιπα headers έχουν ένα id, οπότε η ίδια
 * συνάρτηση καλύπτει και τα δύο.
 */
function firstMessageId(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }

  for (const token of value.trim().split(/\s+/)) {
    const id = token.replace(/^</, '').replace(/>$/, '').trim();
    if (id.length > 0) {
      return id;
    }
  }

  return null;
}
