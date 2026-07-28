/**
 * Τα δημόσια DTO του discovery του Desk (T31): ό,τι ακριβώς χρειάζεται η
 * φόρμα ρυθμίσεων για να δείξει λίστες αντί να ζητά χειροκίνητα IDs.
 *
 * Τα ονόματα των πεδίων του Zoho **διαφέρουν** από τα δικά μας: το org λέγεται
 * `companyName`/`portalName` και το `id` έρχεται άλλοτε ως αριθμός, άλλοτε ως
 * string. Η μετάφραση γίνεται στον client — μία φορά, στο σύνορο.
 */

/** Ένας οργανισμός του Desk (`GET /api/v1/organizations`). */
export interface DeskOrganization {
  readonly id: string;
  readonly name: string;
}

/** Ένα τμήμα του ενεργού org (`GET /api/v1/departments?isEnabled=true`). */
export interface DeskDepartment {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

/** Ένα στοιχείο του `GET /api/v1/organizations`, όπως ακριβώς έρχεται. */
export interface DeskOrganizationWire {
  readonly id: string | number;
  readonly companyName?: string;
  readonly portalName?: string;
}

/** Ένα στοιχείο του `GET /api/v1/departments`, όπως ακριβώς έρχεται. */
export interface DeskDepartmentWire {
  readonly id: string | number;
  readonly name: string;
  readonly isDefault?: boolean;
}
