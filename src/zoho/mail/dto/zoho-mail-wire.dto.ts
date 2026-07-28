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
 * Ένα στοιχείο του `GET /messages/view`. **Υπόθεση σχήματος** (καμία
 * επιβεβαίωση από `.zoho-discovery/`): `receivedTime` ως epoch millis σε
 * string, `fromAddress` πιθανώς `"Όνομα" <email>`, `hasAttachment` ως
 * string `"true"`/`"false"`.
 */
export interface ZohoMailMessageWire {
  readonly messageId: string;
  readonly threadId: string;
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
