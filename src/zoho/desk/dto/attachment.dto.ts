/**
 * Ανέβασμα αρχείου σε ticket:
 * `POST /api/v1/tickets/{ticketId}/attachments`, `multipart/form-data`,
 * πεδίο **`file`**.
 *
 * Επιβεβαιωμένα ζωντανά (demo org, D14):
 *
 * - Επιτυχία: `200 OK` (όχι 201) με κλειδιά `id`, `creatorId`, `name`,
 *   `size`, `isPublic`, `createdTime`, `previewurl`, `href`. Πρόσεξε το
 *   `previewurl` — όλα πεζά, όχι `previewURL`.
 * - `isPublic` επιστρέφεται **`false`** από προεπιλογή: το συνημμένο μένει
 *   εσωτερικό, ορατό μόνο σε agents και **όχι** στο customer portal. Αυτό
 *   ακριβώς θέλουμε για δεδομένα πελάτη, οπότε το πεδίο **δεν στέλνεται
 *   καθόλου** στο αίτημα (δες `ZohoDeskClient.uploadAttachment`).
 * - Ανύπαρκτο ticket: `404` με σώμα
 *   `{"errorCode":"URL_NOT_FOUND","message":"..."}`.
 * - Headers: `Authorization: Zoho-oauthtoken <token>` και `orgId`.
 *
 * **ΑΝΕΠΙΒΕΒΑΙΩΤΟ**: το ανώτατο μέγεθος αρχείου. Το ζωντανό probe ανέβασε
 * 48 bytes — δεν δοκιμάστηκε κανένα όριο και δεν το υποθέτουμε εδώ. Όποιος
 * καλών χρειάζεται όριο, το επιβάλλει μόνος του (πολιτική, όχι μεταφορά).
 *
 * **ΑΝΕΠΙΒΕΒΑΙΩΤΟ**: ο τύπος του `size` στο JSON. Το Zoho στέλνει τα
 * αριθμητικά πεδία άλλοτε ως string και άλλοτε ως number· εδώ γίνεται
 * δεκτό και το ένα και το άλλο αντί να κανονικοποιηθεί σε τυφλή βάση.
 */

/** Το αρχείο όπως το δίνει ο caller — bytes στη μνήμη, όχι stream. */
export interface AttachmentUpload {
  /**
   * Όπως ήρθε από το email, **untrusted**. Καθαρίζεται από τον
   * `sanitizeAttachmentFilename` τη στιγμή που φτιάχνεται το `FormData`.
   */
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/** Ό,τι επιστρέφει το Desk μετά το ανέβασμα. */
export interface DeskAttachment {
  readonly id: string;
  readonly name: string;
  /** Πάντα `false` όσο δεν στέλνουμε `isPublic` στο αίτημα. */
  readonly isPublic: boolean;
  readonly size?: string | number;
  readonly creatorId?: string;
  readonly createdTime?: string;
  readonly previewurl?: string;
  readonly href?: string;
}
