import {
  BadGatewayException,
  Controller,
  Get,
  Logger,
  Query,
  UseGuards,
} from '@nestjs/common';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { ZohoApiError } from '../common/errors/domain-errors';
import { ZohoDeskClient } from '../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import { BearerGuard } from './bearer.guard';

/**
 * Πόσο ζει μια λίστα discovery. Ο λογαριασμός έχει 227 φακέλους (D15) και το
 * UI ζητά τη λίστα σε κάθε άνοιγμα της φόρμας — χωρίς cache, κάθε refresh της
 * σελίδας θα ήταν πέντε κλήσεις προς Zoho/OpenRouter.
 */
export const DISCOVERY_CACHE_TTL_MS = 60_000;

/** Το `structured_outputs` του D10, όπως το ονομάζει το OpenRouter. */
const STRUCTURED_OUTPUTS_PARAMETER = 'structured_outputs';

export interface MailAccountOption {
  readonly id: string;
  readonly name: string;
  readonly primaryEmail: string;
}

export interface MailFolderOption {
  readonly id: string;
  readonly path: string;
  readonly name: string;
}

export interface DeskOrganizationOption {
  readonly id: string;
  readonly name: string;
  /**
   * Έχει το token πρόσβαση σε αυτό το org; Τρεις τιμές, όχι δύο —
   * «δεν έχει πρόσβαση» και «δεν απαντήσαμε» δεν είναι το ίδιο πράγμα
   * (T35, ίδιο σκεπτικό με το «μπλοκάρει μόνο το βέβαιο όχι» του D19):
   *
   * - `true` — η φθηνή κλήση πέτυχε, το org δουλεύει.
   * - `false` — **βέβαιο όχι**: το Desk απάντησε `403` (D14 — το production
   *   org δεν είναι προσβάσιμο από το token του demo).
   * - `null` — **άγνωστο**: καμία απάντηση (timeout, δίκτυο) ή απάντηση που
   *   δεν είναι `403` (π.χ. `5xx`). Δεν σημαίνει «όχι» — σημαίνει «δεν
   *   κρίθηκε». Το UI δείχνει άγνωστη προσβασιμότητα, όχι απενεργοποιημένο.
   */
  readonly accessible: boolean | null;
}

export interface DeskDepartmentOption {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

export interface LlmModelOption {
  readonly id: string;
  readonly name: string;
  /** Ο έλεγχος του D10, **ορατός πριν** την επιλογή αντί για crash μετά. */
  readonly supportsStructuredOutputs: boolean;
}

interface CacheEntry {
  readonly value: unknown;
  readonly expiresAt: number;
}

/**
 * Τα IDs επιλέγονται από λίστα αντί να ανακαλύπτονται με script (T31).
 *
 * ── Τρεις κανόνες που το ορίζουν ─────────────────────────────────────
 * 1. **Ποτέ κενή λίστα σε αποτυχία.** Κενή λίστα σημαίνει «δεν υπάρχουν
 *    φάκελοι» και στέλνει τον χρήστη να ψάχνει λάθος πράγμα· κάθε αποτυχία
 *    γίνεται `502` με σαφή αιτία.
 * 2. **Τα μοντέλα επιστρέφονται όλα, με σημαία.** Το φιλτράρισμα των
 *    ασύμβατων θα έκανε ένα μοντέλο που λείπει να διαβάζεται ως σφάλμα του
 *    συστήματος. Η σημαία υπολογίζεται **εδώ** — ο client μένει χαζός.
 * 3. **Τίποτα ακατέργαστο προς τα έξω.** Οι απαντήσεις του Zoho κουβαλούν
 *    δεκάδες πεδία· εδώ φεύγουν μόνο τα τρία-τέσσερα του συμβολαίου, και τα
 *    μηνύματα σφάλματος χτίζονται από status/όνομα σφάλματος, ποτέ από το
 *    κείμενο του υποκείμενου σφάλματος (που μπορεί να κουβαλά URL ή κλειδί).
 * 4. **Τα orgs επιστρέφονται όλα, με `accessible` (T35).** Ίδιο μοτίβο με τα
 *    μοντέλα: ένα μη προσβάσιμο org (D14 — το production org δίνει `403` στο
 *    token του demo) δεν φιλτράρεται έξω, δείχνεται απενεργοποιημένο με
 *    εξήγηση. «Δεν έχει πρόσβαση» (`403`, βέβαιο) και «δεν απάντησε»
 *    (timeout/δίκτυο, άγνωστο) είναι διαφορετικά πράγματα — `accessible` έχει
 *    τρεις τιμές ακριβώς γι' αυτό.
 */
@UseGuards(BearerGuard)
@Controller('admin/discovery')
export class DiscoveryController {
  private readonly logger = new Logger(DiscoveryController.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly mail: ZohoMailClient,
    private readonly desk: ZohoDeskClient,
    private readonly openRouter: OpenRouterClient,
  ) {}

  /**
   * Υπάρχει επειδή το `zohoMailAccountId` είναι **υποχρεωτική** ρύθμιση:
   * χωρίς αυτό θα ήταν το μοναδικό ID που ο χρήστης θα έπρεπε ακόμη να βρει
   * τρέχοντας `pnpm zoho:discover` — δηλαδή ακριβώς ο πόνος που η φάση αυτή
   * υπάρχει για να λύσει.
   */
  @Get('mail/accounts')
  async accounts(): Promise<MailAccountOption[]> {
    return this.cached('mail/accounts', async () => {
      const accounts = await this.mail.listAccounts();
      return accounts.map((account) => ({
        id: account.accountId,
        // Χωρίς displayName, το email είναι η μόνη ετικέτα που αναγνωρίζει ο
        // χρήστης — κενό όνομα σε λίστα επιλογής δεν επιλέγεται.
        name: account.displayName || account.primaryEmail,
        primaryEmail: account.primaryEmail,
      }));
    });
  }

  /** Οι φάκελοι εξαρτώνται από τον λογαριασμό — εξ ου το `?accountId=`. */
  @Get('mail/folders')
  async folders(
    @Query('accountId') accountId?: string,
  ): Promise<MailFolderOption[]> {
    return this.cached(`mail/folders:${accountId ?? ''}`, async () => {
      const folders = await this.mail.listFolders(accountId);
      return folders.map((folder) => ({
        id: folder.folderId,
        path: folder.path,
        name: folder.name,
      }));
    });
  }

  /**
   * Κάθε org παίρνει `accessible` (T35): μη προσβάσιμα orgs **δεν**
   * φιλτράρονται έξω — ένα org που λείπει από τη λίστα διαβάζεται ως σφάλμα
   * του συστήματος, ενώ ένα απενεργοποιημένο με εξήγηση λέει την αλήθεια
   * (ίδιο μοτίβο με τα μοντέλα, D19/T31).
   *
   * Ο έλεγχος τρέχει **παράλληλα** για όλα τα orgs (`Promise.all`, όχι
   * σειριακό `for`), και αποτυχία ενός ελέγχου δεν κάνει το endpoint `502` —
   * μόνο αποτυχία του ίδιου του `listOrganizations()` το κάνει, γιατί αυτή
   * είναι η μόνη κλήση που ρωτάει «ποιά orgs υπάρχουν» αντί για «λειτουργεί
   * αυτό το org».
   */
  @Get('desk/organizations')
  async organizations(): Promise<DeskOrganizationOption[]> {
    return this.cached('desk/organizations', async () => {
      const organizations = await this.desk.listOrganizations();
      return Promise.all(
        organizations.map(async (organization) => ({
          id: organization.id,
          name: organization.name,
          accessible: await this.checkOrganizationAccess(organization.id),
        })),
      );
    });
  }

  /**
   * Η «φθηνή κλήση ανά org» του T35: `listDepartments(orgId)` πετυχαίνει μόνο
   * αν το token έχει πρόσβαση στο org. Ποτέ δεν πετάει — η επιστρεφόμενη τιμή
   * είναι πάντα μία από τις τρεις του `DeskOrganizationOption.accessible`.
   */
  private async checkOrganizationAccess(
    orgId: string,
  ): Promise<boolean | null> {
    try {
      await this.desk.listDepartments(orgId);
      return true;
    } catch (error) {
      // Μόνο το βέβαιο 403 γίνεται `false`. Οτιδήποτε άλλο —timeout, δίκτυο,
      // 5xx— δεν αποδεικνύει έλλειψη πρόσβασης, άρα μένει `null` (D19: το
      // ίδιο σκεπτικό με «μπλοκάρει μόνο το βέβαιο όχι»).
      if (error instanceof ZohoApiError && error.status === 403) {
        return false;
      }
      return null;
    }
  }

  /**
   * Τα departments αφορούν το **ενεργό** org. Το `?orgId=` επιτρέπει στο UI να
   * δείχνει τμήματα καθώς ο χρήστης αλλάζει org, πριν σωθεί τίποτα.
   */
  @Get('desk/departments')
  async departments(
    @Query('orgId') orgId?: string,
  ): Promise<DeskDepartmentOption[]> {
    return this.cached(`desk/departments:${orgId ?? ''}`, async () => {
      const departments = await this.desk.listDepartments(orgId);
      return departments.map((department) => ({
        id: department.id,
        name: department.name,
        isDefault: department.isDefault,
      }));
    });
  }

  @Get('llm/models')
  async models(): Promise<LlmModelOption[]> {
    return this.cached('llm/models', async () => {
      const models = await this.openRouter.listModels();
      return models.map((model) => ({
        id: model.id,
        name: model.name,
        supportsStructuredOutputs: model.supportedParameters.includes(
          STRUCTURED_OUTPUTS_PARAMETER,
        ),
      }));
    });
  }

  /**
   * Cache ανά endpoint **και παράμετρο**, με αποτυχίες εκτός: μια στιγμιαία
   * αποτυχία δεν επιτρέπεται να «κολλήσει» για ένα λεπτό — ο χρήστης που
   * διορθώνει credentials θα ξαναδοκίμαζε και θα έβλεπε το ίδιο σφάλμα.
   */
  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const entry = this.cache.get(key);
    if (entry !== undefined && entry.expiresAt > Date.now()) {
      return entry.value as T;
    }

    const value = await this.attempt(key, load);
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS,
    });

    return value;
  }

  private async attempt<T>(key: string, load: () => Promise<T>): Promise<T> {
    try {
      return await load();
    } catch (error) {
      const service = serviceOf(key);
      this.logger.warn(
        `Το discovery "${key}" απέτυχε: ${service} — ${describe(error)}.`,
      );

      throw new BadGatewayException(
        `Το ${service} δεν απάντησε (${describe(error)}). ` +
          'Έλεγξε τα credentials και τα scopes του, και δοκίμασε ξανά.',
      );
    }
  }
}

/** Ποιο εξωτερικό σύστημα εξυπηρετεί το endpoint — μπαίνει στο μήνυμα. */
function serviceOf(key: string): string {
  if (key.startsWith('mail/')) return 'Zoho Mail';
  if (key.startsWith('desk/')) return 'Zoho Desk';
  return 'OpenRouter';
}

/**
 * Σταθερή, ακίνδυνη περιγραφή: status όταν υπάρχει, αλλιώς το **όνομα** του
 * σφάλματος. Ποτέ το `message` — μπορεί να κουβαλά URL, σώμα απάντησης ή
 * ακόμη και κλειδί API που πέρασε σε μήνυμα βιβλιοθήκης.
 */
function describe(error: unknown): string {
  if (error instanceof ZohoApiError) {
    return error.status === null
      ? (error.reason ?? 'χωρίς απάντηση')
      : `HTTP ${error.status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'άγνωστο σφάλμα';
}
