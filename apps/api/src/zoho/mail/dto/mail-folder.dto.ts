/**
 * Δημόσιο DTO του `ZohoMailClient.listFolders()` — ήδη κανονικοποιημένα
 * ονόματα πεδίων (`name`/`type`), σε αντίθεση με το raw `folderName`/
 * `folderType` του `ZohoMailFolderWire`.
 */
export interface MailFolder {
  readonly folderId: string;
  readonly name: string;
  readonly path: string;
  readonly type: string;
}
