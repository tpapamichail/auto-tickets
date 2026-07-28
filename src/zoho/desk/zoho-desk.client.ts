import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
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
 * Το `orgId` περνά **μία φορά**, στο `extraHeaders` του factory, οπότε
 * ταξιδεύει αυτόματα σε κάθε κλήση — αρχική και retry. Χωρίς αυτό το
 * header το Desk απαντά 401 που μοιάζει (παραπλανητικά) με πρόβλημα token
 * αντί για λάθος οργανισμό.
 *
 * Το «βρες ή δημιούργησε contact» και κάθε άλλη απόφαση ανήκουν στο act
 * stage (T21) — αυτός ο client απλώς εκτελεί το αίτημα που του δίνουν.
 */
@Injectable()
export class ZohoDeskClient {
  private readonly http: ZohoHttpClient;

  constructor(factory: ZohoHttpClientFactory, config: AppConfigService) {
    this.http = factory.create({
      service: 'DESK',
      baseUrl: config.zohoDeskBaseUrl,
      extraHeaders: { orgId: config.zohoDeskOrgId },
    });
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
    });

    return response?.data?.[0] ?? null;
  }

  async createContact(input: CreateContactInput): Promise<DeskContact> {
    return this.http.json<DeskContact>({
      method: 'POST',
      path: '/api/v1/contacts',
      body: input,
    });
  }

  async createTicket(input: CreateTicketInput): Promise<DeskTicket> {
    return this.http.json<DeskTicket>({
      method: 'POST',
      path: '/api/v1/tickets',
      body: input,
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
    });
  }

  async addComment(ticketId: string, body: string): Promise<void> {
    await this.http.send({
      method: 'POST',
      path: `/api/v1/tickets/${ticketId}/comments`,
      body: { content: body, isPublic: true },
    });
  }
}
