import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import { requireSetting } from '../../config/settings.types';
import { ZohoHttpClient, ZohoHttpClientFactory } from '../zoho-http.client';
import { CreateContactInput, DeskContact } from './dto/contact.dto';
import { CreateTicketInput, DeskTicket } from './dto/ticket.dto';

interface ContactSearchResponse {
  readonly data?: readonly DeskContact[];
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

  async addComment(ticketId: string, body: string): Promise<void> {
    await this.http.send({
      method: 'POST',
      path: `/api/v1/tickets/${ticketId}/comments`,
      body: { content: body, isPublic: true },
      headers: await this.headers(),
    });
  }
}
