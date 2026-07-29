/**
 * Δημόσιο DTO του `ZohoMailClient.listLabels()` — ήδη κανονικοποιημένο όνομα
 * πεδίου (`name`), σε αντίθεση με το raw `labelName` του `ZohoMailLabelWire`.
 *
 * ΠΡΟΣΟΧΗ: το wire σχήμα πίσω από αυτό δεν έχει ζωντανό snapshot (D24) — δες
 * το σχόλιο του `ZohoMailLabelWire`.
 */
export interface MailLabel {
  readonly labelId: string;
  readonly name: string;
  readonly color?: string;
}
