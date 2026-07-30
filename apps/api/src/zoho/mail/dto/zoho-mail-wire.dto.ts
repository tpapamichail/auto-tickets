/**
 * Σχήματα **ακριβώς** όπως τα επιστρέφει το Zoho Mail API («wire
 * format»). Ζουν ξεχωριστά από τα δημόσια DTO (π.χ. `MailFolder`) και από
 * το `MailMessageSummary` (`src/processing/pipeline.types.ts`) γιατί το
 * Zoho δίνει τιμές σε δικές του συμβάσεις (epoch millis ως string,
 * `"Όνομα" <email>` σε ένα πεδίο, `folderName`/`folderType` αντί για
 * `name`/`type`) — ο `ZohoMailClient` είναι το μόνο σημείο που ξέρει και
 * μεταφράζει αυτές τις συμβάσεις.
 *
 * ΣΗΜΕΙΩΣΗ ΠΗΓΗΣ: το `.zoho-discovery/` του repo έχει μόνο πραγματικά
 * snapshots για `accounts` και `folders` (βλ. `scripts/zoho-discover.mjs`,
 * που μαζί με το raw JSON κάνει mapping `folderName → name`,
 * `folderType → type` — άρα το raw σχήμα των folders παρακάτω είναι
 * επιβεβαιωμένο). Δεν υπάρχει snapshot για `messages/view`,
 * `content` ή `updatemessage` — τα σχήματά τους παρακάτω βασίζονται στην
 * επίσημη τεκμηρίωση του Zoho Mail API και σημειώνονται ρητά ως υπόθεση.
 */

/** Κοινό «φάκελο» απάντησης του Zoho Mail: `{ status, data }`. */
export interface ZohoMailApiEnvelope<T> {
  readonly status: {
    readonly code: number;
    readonly description: string;
  };
  readonly data: T;
}

/**
 * Ένα στοιχείο του `GET /messages/view`. Σχήμα **επιβεβαιωμένο** ζωντανά
 * (2026-07-28): `receivedTime` epoch millis σε string, `fromAddress` ως
 * `"Όνομα" <email>`, `hasAttachment` string `"true"`/`"false"`.
 *
 * **Δεν υπάρχει `threadId`** — ούτε εδώ, ούτε στο message details, και το
 * `threadView=true` απορρίπτεται με `EXTRA_PARAM_FOUND`. Το νήμα προκύπτει
 * από τα RFC 5322 headers· δες `processing/thread-key.ts`.
 */
export interface ZohoMailMessageWire {
  readonly messageId: string;
  readonly folderId: string;
  readonly fromAddress: string;
  readonly subject: string;
  /** Epoch millis **ως string** — δες `parseReceivedTime`. */
  readonly receivedTime: string;
  readonly toAddress?: string;
  /** Το Zoho το δίνει ως string boolean, όχι πραγματικό boolean. */
  readonly hasAttachment?: string;
  readonly size?: string;
  readonly status?: string;
}

/**
 * Το `data` του `GET /folders/{folderId}/messages/{id}/content`.
 *
 * **Αντικείμενο, όχι string** (επιβεβαιωμένο ζωντανά, 2026-07-28): το κείμενο
 * είναι στο `content`. Αν διαβαστεί το `data` ως κείμενο, το λάθος δεν φαίνεται
 * εδώ αλλά δύο stages παρακάτω, ως `text.replace is not a function`.
 */
export interface ZohoMailContentWire {
  readonly messageId: string;
  readonly content?: string;
}

/**
 * Ένα στοιχείο του `GET /api/accounts`. Σχήμα **επιβεβαιωμένο** από το
 * `scripts/zoho-discover.mjs` (`a.accountId`, `a.primaryEmailAddress ??
 * a.mailboxAddress`, `a.accountDisplayName`) πάνω σε πραγματικό λογαριασμό.
 *
 * Το `accountId` έρχεται άλλοτε ως αριθμός και άλλοτε ως string — γι' αυτό ο
 * client το περνά από `String()`, όπως ακριβώς κάνει και το script.
 */
export interface ZohoMailAccountWire {
  readonly accountId: string | number;
  readonly accountDisplayName?: string;
  readonly primaryEmailAddress?: string;
  readonly mailboxAddress?: string;
}

/**
 * Ένα στοιχείο του `GET /folders`. Σχήμα **επιβεβαιωμένο** από το
 * `scripts/zoho-discover.mjs` (`f.folderName`, `f.folderType`) πάνω σε
 * πραγματικό λογαριασμό.
 */
export interface ZohoMailFolderWire {
  readonly folderId: string;
  readonly folderName: string;
  readonly path: string;
  readonly folderType?: string;
}

/**
 * Ένα στοιχείο του `GET /accounts/{id}/labels`. Σχήμα **επιβεβαιωμένο**
 * ζωντανά (2026-07-30, λογαριασμός `thomas@pointer.gr`, 14 ετικέτες, scope
 * `ZohoMail.tags.READ`, D24).
 *
 * Το όνομα είναι `displayName` — **το `labelName` δεν υπάρχει** στην
 * απάντηση, παρά την αρχική εικασία από την τεκμηρίωση. Το `tagId` έχει
 * **ίδια τιμή** με το `labelId` (εξ ου και το όνομα του scope).
 */
export interface ZohoMailLabelWire {
  readonly labelId: string;
  readonly displayName?: string;
  readonly color?: string;
  readonly tagId?: string;
  readonly sequence?: number;
  readonly URI?: string;
}
