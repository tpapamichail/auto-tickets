import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { MailMessageSummary } from '../../processing/pipeline.types';
import { ZohoHttpClient, ZohoHttpClientFactory } from '../zoho-http.client';
import { MailFolder } from './dto/mail-folder.dto';
import {
  ZohoMailApiEnvelope,
  ZohoMailFolderWire,
  ZohoMailMessageWire,
} from './dto/zoho-mail-wire.dto';

/** `mode` του `PUT /updatemessage` για μετακίνηση φακέλου. */
const MOVE_MESSAGE_MODE = 'moveMessage';

/**
 * Χαζός HTTP wrapper πάνω από το Zoho Mail API. **Καμία business logic**:
 * καμία λογική watermark/paging (αυτό είναι δουλειά του poller, T13),
 * κανένας έλεγχος `SHADOW_MODE` (μόνο στο act stage, T21), και κανένα
 * parsing headers/HTML (γίνεται στο rule engine, T16).
 *
 * Η μόνη «μετάφραση» που κάνει ο client είναι η μορφή του Zoho
 * (`receivedTime` ως epoch millis string, `fromAddress` πιθανώς με display
 * name) στο κανονικό `MailMessageSummary` (`src/processing/pipeline.types.ts`).
 *
 * Retry/backoff/401/`ZohoApiError` έρχονται έτοιμα από το `ZohoHttpClient`
 * (T08) — αυτή η κλάση δεν ξαναϋλοποιεί τίποτα από αυτά.
 */
@Injectable()
export class ZohoMailClient {
  private readonly http: ZohoHttpClient;
  private readonly accountId: string;

  constructor(factory: ZohoHttpClientFactory, config: AppConfigService) {
    this.http = factory.create({
      service: 'MAIL',
      baseUrl: config.zohoMailBaseUrl,
    });
    this.accountId = config.zohoMailAccountId;
  }

  /** `GET /messages/view` — μία σελίδα, ό,τι `start`/`limit` δοθούν. */
  async listMessages(params: {
    readonly folderId: string;
    readonly start: number;
    readonly limit: number;
  }): Promise<MailMessageSummary[]> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailMessageWire[]>
    >({
      method: 'GET',
      path: `/api/accounts/${this.accountId}/messages/view`,
      query: {
        folderId: params.folderId,
        start: params.start,
        limit: params.limit,
      },
    });

    return (response.data ?? []).map(toMailMessageSummary);
  }

  /** `GET /messages/{id}/content` — το (HTML) περιεχόμενο του μηνύματος. */
  async getContent(messageId: string): Promise<string> {
    const response = await this.http.json<ZohoMailApiEnvelope<string>>({
      method: 'GET',
      path: `/api/accounts/${this.accountId}/messages/${messageId}/content`,
    });

    return response.data;
  }

  /**
   * `GET /messages/{id}/originalmessage` — raw RFC822. Το parsing των
   * headers **δεν** γίνεται εδώ· ο client μένει χαζός.
   */
  getOriginalMessage(messageId: string): Promise<string> {
    return this.http.text({
      method: 'GET',
      path: `/api/accounts/${this.accountId}/messages/${messageId}/originalmessage`,
    });
  }

  /** `PUT /updatemessage` σε mode `moveMessage`. */
  async moveToFolder(messageId: string, folderId: string): Promise<void> {
    await this.http.send({
      method: 'PUT',
      path: `/api/accounts/${this.accountId}/updatemessage`,
      body: {
        mode: MOVE_MESSAGE_MODE,
        messageId: [messageId],
        destfolderId: folderId,
      },
    });
  }

  /** `GET /folders` — όλοι οι φάκελοι του λογαριασμού. */
  async listFolders(): Promise<MailFolder[]> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailFolderWire[]>
    >({
      method: 'GET',
      path: `/api/accounts/${this.accountId}/folders`,
    });

    return (response.data ?? []).map(toMailFolder);
  }
}

/**
 * `ZohoMailMessageWire` → `MailMessageSummary`: η μόνη μετάφραση που
 * επιτρέπεται στον client (δες σχόλιο κλάσης).
 */
function toMailMessageSummary(wire: ZohoMailMessageWire): MailMessageSummary {
  const { address, name } = normalizeFromAddress(wire.fromAddress);
  const hasAttachment = parseHasAttachment(wire.hasAttachment);

  const summary: MailMessageSummary = {
    messageId: wire.messageId,
    threadId: wire.threadId,
    folderId: wire.folderId,
    fromAddress: address,
    subject: wire.subject,
    receivedTime: parseReceivedTime(wire.receivedTime),
  };

  return {
    ...summary,
    ...(name !== undefined ? { fromName: name } : {}),
    ...(hasAttachment !== undefined ? { hasAttachment } : {}),
  };
}

function toMailFolder(wire: ZohoMailFolderWire): MailFolder {
  return {
    folderId: wire.folderId,
    name: wire.folderName,
    path: wire.path,
    type: wire.folderType ?? '',
  };
}

/**
 * `"Όνομα" <email>` / `Όνομα <email>` / `email` → διεύθυνση σε πεζά,
 * χωρίς display name, και το (προαιρετικό) όνομα ξεχωριστά.
 *
 * Το `MailMessageSummary.fromAddress` πρέπει να είναι **καθαρή**
 * διεύθυνση: πάνω της τρέχουν τα `DROP_SENDERS`/`BLOCKED_DOMAINS` και η
 * αναζήτηση επαφής στο Desk (δες `pipeline.types.ts`).
 */
function normalizeFromAddress(raw: string): {
  address: string;
  name?: string;
} {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(raw);

  if (!match) {
    return { address: raw.trim().toLowerCase() };
  }

  const [, rawName, rawEmail] = match;
  const name = rawName.trim();

  return {
    address: rawEmail.trim().toLowerCase(),
    ...(name.length > 0 ? { name } : {}),
  };
}

/** Epoch millis **ως string** (σύμβαση Zoho) → `Date`. */
function parseReceivedTime(raw: string): Date {
  return new Date(Number(raw));
}

/** Το Zoho δίνει το flag ως string· κανένα άλλο κείμενο δεν σημαίνει `true`. */
function parseHasAttachment(raw: string | undefined): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw === 'true' || raw === '1';
}
