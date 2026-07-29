import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { SETTINGS_DEFINITION } from '../../config/settings.schema';
import type { SettingKey } from '../../config/settings.schema';
import { SettingsService } from '../../config/settings.service';
import { requireSetting } from '../../config/settings.types';
import { MailMessageSummary } from '../../processing/pipeline.types';
import { ZohoHttpClient, ZohoHttpClientFactory } from '../zoho-http.client';
import { MailAccount } from './dto/mail-account.dto';
import { MailFolder } from './dto/mail-folder.dto';
import { MailLabel } from './dto/mail-label.dto';
import {
  ZohoMailAccountWire,
  ZohoMailApiEnvelope,
  ZohoMailContentWire,
  ZohoMailFolderWire,
  ZohoMailLabelWire,
  ZohoMailMessageWire,
} from './dto/zoho-mail-wire.dto';

/** `mode` του `PUT /updatemessage` για μετακίνηση φακέλου. */
const MOVE_MESSAGE_MODE = 'moveMessage';

/** `mode` του `PUT /updatemessage` για σήμανση ως διαβασμένο. */
const MARK_AS_READ_MODE = 'markAsRead';

/** `mode` του `PUT /updatemessage` για εφαρμογή ετικέτας (D24). */
const APPLY_LABEL_MODE = 'applyLabel';

/**
 * Οι τέσσερις ρυθμίσεις-φάκελοι που επικυρώνει το D15/D16. Δηλωμένες μία φορά
 * εδώ: ο `ReadinessService` και το validation του T31 τις χρειάζονται και οι
 * δύο, και μια δεύτερη λίστα θα ξεχνούσε τον επόμενο φάκελο που θα προστεθεί.
 */
export const MAIL_FOLDER_SETTING_KEYS = [
  'zohoMailInboxFolderId',
  'zohoMailReviewFolderId',
  'zohoMailTicketedFolderId',
  'zohoMailSkippedFolderId',
] as const;

export type MailFolderSettingKey = (typeof MAIL_FOLDER_SETTING_KEYS)[number];

/**
 * Ό,τι ακριβώς χρειάζεται ο έλεγχος — όχι ολόκληρο snapshot. Έτσι τον καλεί
 * και το validation **πριν** την αποθήκευση (T31), που δουλεύει πάνω σε τιμές
 * που δεν έχουν γραφτεί ακόμη πουθενά.
 *
 * Τα folder ids είναι **προαιρετικά** (D24): ελέγχονται όσα δοθούν. Ο καλών
 * περνά το inbox πάντα και τους προορισμούς μόνο όταν κάποιο disposition τους
 * ζητά — ένα ρυθμισμένο folder id που δεν χρησιμοποιείται δεν πρέπει να κρατά
 * το gate κλειστό επειδή κάποιος έσβησε τον φάκελο.
 *
 * Το `zohoMailAccountId` είναι προαιρετικό και υπάρχει ακριβώς για την κλήση
 * του PUT: μια αλλαγή που αγγίζει **ταυτόχρονα** λογαριασμό και φακέλους
 * πρέπει να ελέγξει τους νέους φακέλους στον **νέο** λογαριασμό. Όταν λείπει,
 * ισχύει ο αποθηκευμένος λογαριασμός — ό,τι έκανε ο έλεγχος πάντα (readiness).
 */
export type MailFolderSettings = Readonly<
  Partial<Record<MailFolderSettingKey, string>>
> & {
  readonly zohoMailAccountId?: string;
};

/** Το αποτέλεσμα του ελέγχου του D15 — ποτέ exception, πάντα απάντηση. */
export type FolderVerification =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'missing';
      readonly missing: readonly MailFolderSettingKey[];
      readonly detail: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'unreachable';
      readonly detail: string;
    };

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

  constructor(
    factory: ZohoHttpClientFactory,
    config: AppConfigService,
    private readonly settings: SettingsService,
  ) {
    // Το base url είναι bootstrap (region, D17/D1) — μπαίνει μία φορά στην
    // κατασκευή. Το `accountId` είναι λειτουργική ρύθμιση και διαβάζεται ανά
    // κλήση: αλλαγή λογαριασμού από το UI πρέπει να ισχύει χωρίς restart.
    this.http = factory.create({
      service: 'MAIL',
      baseUrl: config.zohoMailBaseUrl,
    });
  }

  /**
   * Το accountId της **τρέχουσας** κλήσης. Λείπει → `MissingSettingError`
   * αντί για path `/api/accounts/undefined/...` που θα γύριζε ακατανόητο 404.
   */
  private async accountId(): Promise<string> {
    return requireSetting(await this.settings.snapshot(), 'zohoMailAccountId');
  }

  /**
   * Ο έλεγχος του D15/D16: τα folder IDs που **δόθηκαν** αντιστοιχούν σε
   * υπαρκτούς φακέλους του λογαριασμού; Το app **δεν δημιουργεί ποτέ
   * φακέλους** — τους φτιάχνει το `pnpm zoho:discover --create-folders`.
   *
   * Ελέγχονται μόνο όσα κλειδιά έχουν τιμή (D24): ο καλών δίνει το inbox πάντα
   * και τους προορισμούς μόνο όσων εκβάσεων τους χρησιμοποιούν.
   *
   * **Ήταν boot check που κρασάριζε τη διεργασία· τώρα απαντά** (D18). Η αξία
   * του δεν άλλαξε: χωρίς αυτόν, ένα λάθος ID φαίνεται μόνο ως αποτυχία
   * μετακίνησης ενός μηνύματος τη φορά, με τα emails να συσσωρεύονται σιωπηλά
   * στο inbox. Γι' αυτό ο `ReadinessService` το μεταφράζει σε 503 και ο poller
   * σταματά να σαρώνει μέχρι να διορθωθεί.
   *
   * Δεν πετά ποτέ: το Zoho που δεν απαντά γίνεται `unreachable`, όχι exception.
   */
  async verifyFolders(
    settings: MailFolderSettings,
  ): Promise<FolderVerification> {
    let folders: MailFolder[];

    try {
      folders = await this.listFolders(settings.zohoMailAccountId);
    } catch {
      // Σκόπιμα δεν προωθείται το σφάλμα: μπορεί να περιέχει URL/σώμα.
      return {
        ok: false,
        reason: 'unreachable',
        detail:
          'Ο έλεγχος φακέλων δεν ολοκληρώθηκε: το Zoho Mail δεν απάντησε. ' +
          'Αν τα folder IDs είναι λάθος, θα φανεί ως αποτυχία μετακίνησης.',
      };
    }

    const known = new Set(folders.map((folder) => folder.folderId));
    // Κενή τιμή δεν είναι «ανύπαρκτος φάκελος» αλλά «δεν δόθηκε»: το
    // `MISSING_SETTING`/`DISPOSITION_TARGET_MISSING` το λέει το readiness, με
    // μήνυμα που οδηγεί στη σωστή διόρθωση.
    const missing = MAIL_FOLDER_SETTING_KEYS.filter((key) => {
      const value = settings[key];
      return (
        typeof value === 'string' && value.trim() !== '' && !known.has(value)
      );
    });

    if (missing.length === 0) {
      return { ok: true };
    }

    const detail = missing
      .map((key) => `${settingLabel(key)}="${settings[key]}"`)
      .join(', ');

    return {
      ok: false,
      reason: 'missing',
      missing,
      detail:
        `Τα παρακάτω folder IDs δεν υπάρχουν στον λογαριασμό Zoho Mail: ${detail}. ` +
        'Τρέξε `pnpm zoho:discover --folder <όνομα>` για να βρεις το σωστό ID, ή ' +
        '`pnpm zoho:discover --create-folders` για να δημιουργηθούν οι φάκελοι (D15).',
    };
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
      path: `/api/accounts/${await this.accountId()}/messages/view`,
      query: {
        folderId: params.folderId,
        start: params.start,
        limit: params.limit,
      },
    });

    return (response.data ?? []).map(toMailMessageSummary);
  }

  /**
   * `GET /folders/{folderId}/messages/{id}/content` — το (HTML) περιεχόμενο.
   *
   * Το `folderId` είναι **υποχρεωτικό** στο path: η παραλλαγή
   * `/messages/{id}/content` απαντά 404 (επιβεβαιωμένο ζωντανά, 2026-07-28).
   * Το `originalmessage` παρακάτω δουλεύει και χωρίς — μην «διορθώσεις» το ένα
   * κατ' εικόνα του άλλου.
   */
  async getContent(messageId: string, folderId: string): Promise<string> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailContentWire>
    >({
      method: 'GET',
      path:
        `/api/accounts/${await this.accountId()}/folders/${folderId}` +
        `/messages/${messageId}/content`,
    });

    // Το `data` είναι **αντικείμενο** `{messageId, content}` — όχι το κείμενο.
    // Χωρίς αυτό το unwrap ο normalizer σκάει με `text.replace is not a
    // function`, δύο stages μακριά από την αιτία.
    return response.data?.content ?? '';
  }

  /**
   * `GET /messages/{id}/originalmessage` — το raw RFC822 του μηνύματος.
   *
   * Το endpoint απαντά **JSON** (`application/json`), όχι `message/rfc822`:
   * το RFC822 είναι μέσα στο `data.content`. Διαβασμένο ως ωμό κείμενο, ο
   * header parser «βλέπει» το JSON σαν headers — `{"status"` γίνεται όνομα
   * header, το `Auto-Submitted` δεν βρίσκεται ποτέ και ο κανόνας #1 σιωπηλά
   * δεν πιάνει τίποτα. Καμία εξαίρεση, μόνο λάθος αποφάσεις.
   *
   * Σε αντίθεση με το `getContent`, εδώ **δεν** χρειάζεται folderId στο path.
   *
   * Το parsing των headers δεν γίνεται εδώ· ο client μένει χαζός.
   */
  async getOriginalMessage(messageId: string): Promise<string> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailContentWire>
    >({
      method: 'GET',
      path: `/api/accounts/${await this.accountId()}/messages/${messageId}/originalmessage`,
    });

    return response.data?.content ?? '';
  }

  /** `PUT /updatemessage` σε mode `moveMessage`. */
  async moveToFolder(messageId: string, folderId: string): Promise<void> {
    await this.http.send({
      method: 'PUT',
      path: `/api/accounts/${await this.accountId()}/updatemessage`,
      body: {
        mode: MOVE_MESSAGE_MODE,
        messageId: [messageId],
        destfolderId: folderId,
      },
    });
  }

  /** `PUT /updatemessage` σε mode `markAsRead`. */
  async markAsRead(messageId: string): Promise<void> {
    await this.http.send({
      method: 'PUT',
      path: `/api/accounts/${await this.accountId()}/updatemessage`,
      body: {
        mode: MARK_AS_READ_MODE,
        messageId: [messageId],
      },
    });
  }

  /**
   * `GET /folders` — όλοι οι φάκελοι ενός λογαριασμού.
   *
   * Χωρίς όρισμα ισχύει ο λογαριασμός των ρυθμίσεων. Με όρισμα, ο λογαριασμός
   * που ζήτησε ο καλών: το UI δείχνει φακέλους ενός λογαριασμού που ο χρήστης
   * μόλις διάλεξε και δεν έχει αποθηκευτεί ακόμη (T31).
   */
  async listFolders(accountId?: string): Promise<MailFolder[]> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailFolderWire[]>
    >({
      method: 'GET',
      path: `/api/accounts/${accountId ?? (await this.accountId())}/folders`,
    });

    return (response.data ?? []).map(toMailFolder);
  }

  /**
   * `GET /labels` — όλες οι ετικέτες ενός λογαριασμού (D24).
   *
   * Χωρίς όρισμα ισχύει ο λογαριασμός των ρυθμίσεων. Με όρισμα, ο λογαριασμός
   * που ζήτησε ο καλών — ίδιο μοτίβο με το `listFolders` (T31): το UI δείχνει
   * ετικέτες ενός λογαριασμού που ο χρήστης μόλις διάλεξε και δεν έχει
   * αποθηκευτεί ακόμη.
   *
   * ΠΡΟΣΟΧΗ: το σχήμα της απάντησης **δεν** έχει επιβεβαιωθεί ζωντανά (D24,
   * δες `ZohoMailLabelWire`) — ο mapper (`toMailLabel`) διαβάζει αμυντικά.
   */
  async listLabels(accountId?: string): Promise<MailLabel[]> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailLabelWire[]>
    >({
      method: 'GET',
      path: `/api/accounts/${accountId ?? (await this.accountId())}/labels`,
    });

    return (response.data ?? []).map(toMailLabel);
  }

  /**
   * `PUT /updatemessage` σε mode `applyLabel` (D24).
   *
   * Το `labelId` μπαίνει **σε array** — σκέτο string ή αριθμός απαντά `404
   * JSON_PARSE_ERROR` (επιβεβαιωμένο ζωντανά, D24). Μην το «απλοποιήσεις» στο
   * μοτίβο του `destfolderId` του `moveToFolder`: είναι διαφορετικό πεδίο του
   * ίδιου endpoint, με διαφορετικό τύπο.
   *
   * Καμία απόφαση εδώ για shadow mode ή πότε εφαρμόζεται ετικέτα — δουλειά
   * του act stage (T51). Σφάλμα του Zoho προωθείται αυτούσιο.
   */
  async applyLabel(messageId: string, labelId: string): Promise<void> {
    await this.http.send({
      method: 'PUT',
      path: `/api/accounts/${await this.accountId()}/updatemessage`,
      body: {
        mode: APPLY_LABEL_MODE,
        messageId: [messageId],
        labelId: [labelId],
      },
    });
  }

  /**
   * `GET /api/accounts` — οι λογαριασμοί στους οποίους έχει πρόσβαση το token.
   *
   * **Πετά** σε αποτυχία (δεν επιστρέφει κενή λίστα): ο καλών τη μεταφράζει σε
   * `502`. Κενή λίστα θα σήμαινε «δεν υπάρχουν λογαριασμοί» και θα έστελνε τον
   * χρήστη να ψάχνει λάθος πράγμα.
   */
  async listAccounts(): Promise<MailAccount[]> {
    const response = await this.http.json<
      ZohoMailApiEnvelope<ZohoMailAccountWire[]>
    >({
      method: 'GET',
      path: '/api/accounts',
    });

    return (response.data ?? []).map(toMailAccount);
  }
}

/**
 * `zohoMailReviewFolderId (ZOHO_MAIL_REVIEW_FOLDER_ID)`. Και τα δύο ονόματα
 * μπαίνουν στο μήνυμα: η ρύθμιση αλλάζει πια είτε από το API είτε από το
 * `.env`, και ο διαχειριστής πρέπει να ξέρει και τα δύο σημεία.
 */
function settingLabel(key: SettingKey): string {
  return `${key} (${SETTINGS_DEFINITION[key].env})`;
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

/**
 * `ZohoMailAccountWire` → `MailAccount`. Το `primaryEmailAddress` λείπει σε
 * λογαριασμούς που δεν το δηλώνουν (alias/group) — ίδιο fallback με το
 * `scripts/zoho-discover.mjs`, ώστε script και API να δείχνουν τα ίδια.
 */
function toMailAccount(wire: ZohoMailAccountWire): MailAccount {
  return {
    accountId: String(wire.accountId),
    primaryEmail: wire.primaryEmailAddress ?? wire.mailboxAddress ?? '',
    displayName: wire.accountDisplayName ?? '',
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
 * `ZohoMailLabelWire` → `MailLabel`. **Ποτέ κενό όνομα**: όταν λείπει (ή
 * είναι κενό) το `labelName`, πέφτει στο `labelId` — ίδιο σκεπτικό με το
 * `toMailAccount` (μια ετικέτα χωρίς όνομα δεν επιλέγεται από λίστα).
 */
function toMailLabel(wire: ZohoMailLabelWire): MailLabel {
  return {
    labelId: wire.labelId,
    name: wire.labelName || wire.labelId,
    ...(wire.color !== undefined ? { color: wire.color } : {}),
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
