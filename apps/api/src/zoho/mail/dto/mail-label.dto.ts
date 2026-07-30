/**
 * Δημόσιο DTO του `ZohoMailClient.listLabels()` — ήδη κανονικοποιημένο όνομα
 * πεδίου (`name`), σε αντίθεση με το raw `displayName` του
 * `ZohoMailLabelWire` (σχήμα επιβεβαιωμένο ζωντανά, 2026-07-30, D24).
 */
export interface MailLabel {
  readonly labelId: string;
  readonly name: string;
  readonly color?: string;
}
