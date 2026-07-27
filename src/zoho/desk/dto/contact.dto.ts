/**
 * Χαζό αντικείμενο δεδομένων για το Zoho Desk contact — μόνο τα πεδία που
 * χρειάζεται το υπόλοιπο σύστημα (act stage, T21). Κανένα validation ή
 * sanitization εδώ· αυτό γίνεται πριν φτάσει στον client (T19/T21).
 */
export interface DeskContact {
  readonly id: string;
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email: string;
  readonly phone?: string;
}

/** Payload για `POST /api/v1/contacts`. */
export interface CreateContactInput {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email: string;
  readonly phone?: string;
}
