import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import { requireSetting } from '../../config/settings.types';
import { ZohoHttpClient, ZohoHttpClientFactory } from '../zoho-http.client';
import { sanitizeAttachmentFilename } from './attachment-filename';
import { AttachmentUpload, DeskAttachment } from './dto/attachment.dto';
import { CreateContactInput, DeskContact } from './dto/contact.dto';
import {
  DeskDepartment,
  DeskDepartmentWire,
  DeskOrganization,
  DeskOrganizationFieldWire,
  DeskOrganizationWire,
} from './dto/desk-discovery.dto';
import { CreateTicketInput, DeskTicket } from './dto/ticket.dto';

interface ContactSearchResponse {
  readonly data?: readonly DeskContact[];
}

interface DeskListResponse<T> {
  readonly data?: readonly T[];
}

/**
 * Χαζός HTTP wrapper πάνω από το Zoho Desk API. **Καμία business logic**:
 * όλα τα 401/429/5xx/backoff/`ZohoApiError` τα κάνει το κοινό
 * `ZohoHttpClient` (T08) — εδώ μόνο endpoints, headers και μορφή payload.
 *
 * Το `orgId` είναι πλέον **λειτουργική ρύθμιση** (D17) και διαβάζεται ανά
 * κλήση από τον `SettingsService`, όχι μία φορά στην κατασκευή: αλλαγή
 * οργανισμού από το UI πρέπει να ισχύει χωρίς restart. Μπαίνει στα headers
 * του **αιτήματος**, οπότε ταξιδεύει σε κάθε προσπάθεια — αρχική και retry —
 * αφού το `ZohoHttpClient` ξαναχρησιμοποιεί το ίδιο request object. Χωρίς
 * αυτό το header το Desk απαντά 401 που μοιάζει (παραπλανητικά) με πρόβλημα
 * token αντί για λάθος οργανισμό.
 *
 * Το «βρες ή δημιούργησε contact» και κάθε άλλη απόφαση ανήκουν στο act
 * stage (T21) — αυτός ο client απλώς εκτελεί το αίτημα που του δίνουν.
 */
@Injectable()
export class ZohoDeskClient {
  private readonly http: ZohoHttpClient;

  constructor(
    factory: ZohoHttpClientFactory,
    config: AppConfigService,
    private readonly settings: SettingsService,
  ) {
    this.http = factory.create({
      service: 'DESK',
      baseUrl: config.zohoDeskBaseUrl,
    });
  }

  /**
   * Τα headers που συνοδεύουν **κάθε** κλήση προς το Desk. Λείπει το orgId →
   * `MissingSettingError` αντί για 401 που μοιάζει με πρόβλημα token.
   */
  private async headers(): Promise<Record<string, string>> {
    const snapshot = await this.settings.snapshot();
    return { orgId: requireSetting(snapshot, 'zohoDeskOrgId') };
  }

  /**
   * `null` (όχι exception) όταν δεν βρέθηκε επαφή — το Desk το εκφράζει
   * είτε ως `204 No Content` είτε ως `200` με `{ data: [] }`, ανάλογα με
   * τη διαμόρφωση του org. Και τα δύο καταλήγουν σε `null` εδώ.
   */
  async findContactByEmail(email: string): Promise<DeskContact | null> {
    const response = await this.http.jsonOrNull<ContactSearchResponse>({
      method: 'GET',
      path: '/api/v1/contacts/search',
      query: { email },
      headers: await this.headers(),
    });

    return response?.data?.[0] ?? null;
  }

  async createContact(input: CreateContactInput): Promise<DeskContact> {
    return this.http.json<DeskContact>({
      method: 'POST',
      path: '/api/v1/contacts',
      body: input,
      headers: await this.headers(),
    });
  }

  async createTicket(input: CreateTicketInput): Promise<DeskTicket> {
    return this.http.json<DeskTicket>({
      method: 'POST',
      path: '/api/v1/tickets',
      body: input,
      headers: await this.headers(),
    });
  }

  /**
   * Δεύτερη κλήση, μετά τη δημιουργία ticket — το `POST /api/v1/tickets`
   * δεν δέχεται `tags` (422 `UNPROCESSABLE_ENTITY`, επιβεβαιωμένο ζωντανά).
   * Σχήμα payload/response επιβεβαιωμένα ζωντανά πάνω σε υπάρχον ticket:
   * request `{ "tags": [...] }`, response `{ "data": [{ "name", "tagType",
   * "id" }, ...] }`. Ο caller (T21) αποφασίζει τι κάνει σε αποτυχία.
   */
  async associateTags(
    ticketId: string,
    tags: readonly string[],
  ): Promise<void> {
    await this.http.send({
      method: 'POST',
      path: `/api/v1/tickets/${ticketId}/associateTag`,
      body: { tags },
      headers: await this.headers(),
    });
  }

  /**
   * `POST /api/v1/tickets/{ticketId}/attachments` — `multipart/form-data`,
   * πεδίο `file`. Σχήμα αιτήματος και απάντησης επιβεβαιωμένα ζωντανά· δες
   * `dto/attachment.dto.ts` για τα κλειδιά και για ό,τι έμεινε ανεπιβεβαίωτο.
   *
   * **Χωρίς `isPublic`**: το Desk το βάζει `false` από μόνο του και έτσι το
   * συνημμένο μένει εσωτερικό, εκτός customer portal — που είναι ακριβώς ο
   * κανόνας για δεδομένα πελάτη.
   *
   * Το αρχείο μπαίνει ως `Blob` και όχι ως stream: το ίδιο `FormData`
   * ταξιδεύει σε κάθε προσπάθεια του `ZohoHttpClient`, και μόνο ένα part με
   * bytes στη μνήμη ξαναδιαβάζεται ακέραιο μετά από 429/5xx.
   *
   * Χαζός μεταφορέας: **καμία** πολιτική για μέγεθος, επιτρεπτούς τύπους ή
   * τι γίνεται σε αποτυχία — αυτά ανήκουν στον caller. Το μόνο που επιβάλλει
   * είναι ο καθαρισμός του untrusted `filename`, γιατί αυτό δεν είναι
   * πολιτική αλλά ορθότητα του ίδιου του multipart αιτήματος.
   */
  async uploadAttachment(
    ticketId: string,
    file: AttachmentUpload,
  ): Promise<DeskAttachment> {
    const form = new FormData();
    form.append(
      'file',
      // Το cast υπάρχει επειδή ο τύπος `Uint8Array` (χωρίς παράμετρο) δεν
      // αποκλείει `SharedArrayBuffer`, ενώ το `BlobPart` τον απαιτεί απλό
      // `ArrayBuffer`. Δεν υπάρχει shared memory πουθενά στην εφαρμογή —
      // εναλλακτική θα ήταν ένα ολόκληρο αντίγραφο των bytes ανά ανέβασμα.
      new Blob([file.bytes as BlobPart], { type: file.contentType }),
      sanitizeAttachmentFilename(file.filename),
    );

    return this.http.json<DeskAttachment>({
      method: 'POST',
      path: `/api/v1/tickets/${ticketId}/attachments`,
      body: form,
      headers: await this.headers(),
    });
  }

  /**
   * `GET /api/v1/organizations` — τα orgs στα οποία έχει πρόσβαση το token.
   *
   * **Χωρίς header orgId**: εδώ ρωτάμε ποια orgs υπάρχουν, δεν δουλεύουμε μέσα
   * σε κάποιο. Με το header, ένα λάθος αποθηκευμένο orgId (D14: το production
   * org απαντά 403 στο token του demo) θα εμπόδιζε ακριβώς την κλήση που
   * υπάρχει για να διορθωθεί.
   */
  async listOrganizations(): Promise<DeskOrganization[]> {
    const response = await this.http.json<
      DeskListResponse<DeskOrganizationWire>
    >({
      method: 'GET',
      path: '/api/v1/organizations',
    });

    return (response.data ?? []).map(toDeskOrganization);
  }

  /**
   * `GET /api/v1/departments?isEnabled=true` — τα ενεργά τμήματα ενός org.
   *
   * Χωρίς όρισμα ισχύει το org των ρυθμίσεων. Με όρισμα, το org που ζήτησε ο
   * καλών: το UI δείχνει τμήματα καθώς ο χρήστης αλλάζει org (πριν σωθεί
   * τίποτα) και το validation του T31 ελέγχει το υποψήφιο τμήμα ως προς το
   * **υποψήφιο** org.
   */
  async listDepartments(orgId?: string): Promise<DeskDepartment[]> {
    const response = await this.http.json<DeskListResponse<DeskDepartmentWire>>(
      {
        method: 'GET',
        path: '/api/v1/departments',
        query: { isEnabled: true },
        headers: orgId === undefined ? await this.headers() : { orgId },
      },
    );

    return (response.data ?? []).map(toDeskDepartment);
  }

  /**
   * `GET /api/v1/organizationFields?module=tickets` — οι επιτρεπτές τιμές του
   * picklist `priority` του org (D31, αναθεώρηση του D13).
   *
   * Το `priority` δεν είναι σταθερά του Desk: κάθε οργανισμός το
   * παραμετροποιεί, και λάθος τιμή δεν χαλάει σήμανση αλλά **απορρίπτει κάθε
   * `createTicket`**. Γι' αυτό η πηγή αλήθειας ρωτιέται ζωντανά.
   *
   * Κενή λίστα όταν το πεδίο λείπει ή δεν εκθέτει `allowedValues`: ένα org που
   * δεν δίνει το picklist δεν είναι σπασμένο — απλώς **δεν ξέρουμε**, και το
   * «δεν ξέρω» δεν είναι «όχι» (D19). Ο caller αποφασίζει τι σημαίνει· ο
   * client μένει χαζός.
   */
  async listTicketPriorities(orgId?: string): Promise<string[]> {
    const response = await this.http.json<
      DeskListResponse<DeskOrganizationFieldWire>
    >({
      method: 'GET',
      path: '/api/v1/organizationFields',
      query: { module: 'tickets' },
      headers: orgId === undefined ? await this.headers() : { orgId },
    });

    const field = (response.data ?? []).find((candidate) =>
      /^priority$/i.test(candidate.apiName ?? ''),
    );

    return (field?.allowedValues ?? [])
      .map((allowed) => allowed.value)
      .filter((value): value is string => typeof value === 'string');
  }

  async addComment(ticketId: string, body: string): Promise<void> {
    await this.http.send({
      method: 'POST',
      path: `/api/v1/tickets/${ticketId}/comments`,
      body: { content: body, isPublic: true },
      headers: await this.headers(),
    });
  }
}

/**
 * `DeskOrganizationWire` → `DeskOrganization`. Το όνομα του org είναι το
 * `companyName`· το `portalName` είναι το fallback που χρησιμοποιεί και το
 * `scripts/zoho-discover.mjs` (η τεκμηρίωση λέει σκέτο `name` — δεν υπάρχει).
 */
function toDeskOrganization(wire: DeskOrganizationWire): DeskOrganization {
  return {
    id: String(wire.id),
    name: wire.companyName ?? wire.portalName ?? '',
  };
}

function toDeskDepartment(wire: DeskDepartmentWire): DeskDepartment {
  return {
    id: String(wire.id),
    name: wire.name,
    isDefault: wire.isDefault === true,
  };
}
