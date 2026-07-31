import {
  BadGatewayException,
  Controller,
  Get,
  Logger,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  DeskDepartmentOption,
  DeskOrganizationOption,
  DeskPriorityOption,
  LlmModelOption,
  LlmModelPricing,
  MailAccountOption,
  MailFolderOption,
  MailLabelOption,
} from '@auto-tickets/shared';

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

/**
 * Οι επιλογές κάθε λίστας ζουν ως τύποι στο `@auto-tickets/shared` (T41): το UI
 * χτίζει πάνω τους τα select της φόρμας ρυθμίσεων.
 *
 * Σημείωση για το `DeskOrganizationOption.accessible`: **τρεις** τιμές, όχι
 * δύο — «δεν έχει πρόσβαση» (`false`, βέβαιο 403) και «δεν απαντήσαμε»
 * (`null`, άγνωστο) δεν είναι το ίδιο πράγμα (T35, ίδιο σκεπτικό με το
 * «μπλοκάρει μόνο το βέβαιο όχι» του D19).
 */
export type {
  DeskDepartmentOption,
  DeskOrganizationOption,
  DeskPriorityOption,
  LlmModelOption,
  LlmModelPricing,
  MailAccountOption,
  MailFolderOption,
  MailLabelOption,
};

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
 * 2. **Τα υποψήφια μοντέλα επιστρέφονται όλα, με σημαία — τα σίγουρα μη
 *    υποψήφια όχι.** Ένα *υποψήφιο* LLM που λείπει από τη λίστα διαβάζεται ως
 *    σφάλμα του συστήματος (γι' αυτό τα ασύμβατα με `structured_outputs`
 *    μένουν ορατά, απενεργοποιημένα με εξήγηση — η σημαία υπολογίζεται
 *    **εδώ**, ο client μένει χαζός). Ένας image/audio generator ή
 *    auto-router **δεν είναι υποψήφιος ποτέ** — δηλώνει `structured_outputs`
 *    σαν κανονικό LLM, αλλά ταξινόμηση email σε αυτόν δεν είναι επιλογή που
 *    πρέπει να φαίνεται καν. Αυτά φιλτράρονται έξω με βάση το
 *    `architecture.output_modalities` (`producesOnlyText`): η ασυμβατότητα
 *    του D10 εξακολουθεί να σημαδεύεται και όχι να κρύβεται, γιατί εκεί
 *    πρόκειται για πραγματικό LLM.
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
   * Οι ετικέτες εξαρτώνται από τον λογαριασμό — ίδιο μοτίβο με το
   * `folders()` παραπάνω. **Καμία ειδική μεταχείριση του 401**: το scope για
   * `GET /labels` λείπει σήμερα από το token (D24) — ο `attempt()` το κάνει
   * ήδη `502` με σαφή αιτία, και κενή λίστα εδώ θα έδειχνε «ο λογαριασμός δεν
   * έχει ετικέτες» ενώ το πρόβλημα είναι scope που λείπει (κανόνας 1).
   */
  @Get('mail/labels')
  async labels(
    @Query('accountId') accountId?: string,
  ): Promise<MailLabelOption[]> {
    return this.cached(`mail/labels:${accountId ?? ''}`, async () => {
      const labels = await this.mail.listLabels(accountId);
      return labels.map((label) => ({
        id: label.labelId,
        name: label.name,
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

  /**
   * Οι επιτρεπτές τιμές του picklist `priority` του org (D31/T76) — ίδιο
   * μοτίβο με τα departments, ίδιο cache, ίδιος χειρισμός σφαλμάτων.
   *
   * Ο λόγος που υπάρχει: το `zohoPriority` κάθε γραμμής της αντιστοίχισης
   * είναι ελεύθερο κείμενο, και ένα τυπογραφικό εκεί δεν χαλάει σήμανση —
   * **απορρίπτει κάθε `createTicket`**. Επιλογή από λίστα το προλαβαίνει πριν
   * καν φτάσει στο validation του PUT.
   */
  @Get('desk/priorities')
  async priorities(
    @Query('orgId') orgId?: string,
  ): Promise<DeskPriorityOption[]> {
    return this.cached(`desk/priorities:${orgId ?? ''}`, async () => {
      const values = await this.desk.listTicketPriorities(orgId);
      return values.map((value) => ({ value }));
    });
  }

  @Get('llm/models')
  async models(): Promise<LlmModelOption[]> {
    return this.cached('llm/models', async () => {
      const models = await this.openRouter.listModels();
      return models
        .filter((model) => producesOnlyText(model.outputModalities))
        .map((model) => ({
          id: model.id,
          name: model.name,
          supportsStructuredOutputs: model.supportedParameters.includes(
            STRUCTURED_OUTPUTS_PARAMETER,
          ),
          pricing: perMillion(model.pricing),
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

/**
 * Το φίλτρο του κανόνα 2: κρατά ένα μοντέλο όταν το `output_modalities` **δεν
 * αποδεικνύει** ότι παράγει κάτι πέρα από κείμενο.
 *
 * **Προσοχή στο αντίστροφο λάθος**: «παράγει κείμενο» (`includes('text')`)
 * δεν αρκεί — το Nano Banana 2 έχει `["image","text"]`, παράγει και κείμενο,
 * και θα περνούσε το φίλτρο ενώ είναι image generator. Το σωστό κριτήριο
 * είναι «παράγει **μόνο** κείμενο»: `every === 'text'`.
 *
 * `null` ή πίνακας κενός σημαίνει «δεν ξέρουμε» — κρατιέται, ίδιο σκεπτικό με
 * το τριών-τιμών `accessible` των orgs (D19): άγνωστη modality δεν είναι
 * απόδειξη «όχι». Αν το OpenRouter σταματήσει να δηλώνει το πεδίο, η λίστα
 * δεν πρέπει να αδειάσει.
 */
function producesOnlyText(outputModalities: readonly string[] | null): boolean {
  if (!Array.isArray(outputModalities) || outputModalities.length === 0) {
    return true;
  }

  return outputModalities.every((modality) => modality === 'text');
}

/**
 * Η τιμολόγηση του OpenRouter έρχεται σε **strings, USD ανά token**· ο
 * χειριστής σκέφτεται σε δολάρια ανά εκατομμύριο. Η μετατροπή είναι κρίση και
 * ζει εδώ, όπως και η σημαία του D10 (κανόνας 2 — ο client μένει χαζός).
 *
 * `null` όταν λείπει κάποιο από τα δύο σκέλη ή δεν διαβάζεται ως πεπερασμένος
 * αριθμός. **Ποτέ `0` ως άγνωστο**: το μηδέν σημαίνει δωρεάν μοντέλο και είναι
 * άλλη πληροφορία από «δεν ξέρουμε» — για τον ίδιο λόγο το κενό string δεν
 * περνά, παρότι το `Number('')` δίνει `0`.
 */
function perMillion(
  pricing: { readonly prompt?: string; readonly completion?: string } | null,
): LlmModelPricing | null {
  if (pricing === null || pricing === undefined) {
    return null;
  }

  const prompt = usdPerMillion(pricing.prompt);
  const completion = usdPerMillion(pricing.completion);

  if (prompt === null || completion === null) {
    return null;
  }

  return { promptPerMillionUsd: prompt, completionPerMillionUsd: completion };
}

function usdPerMillion(perToken: string | undefined): number | null {
  if (typeof perToken !== 'string' || perToken.trim() === '') {
    return null;
  }

  const value = Number(perToken);
  return Number.isFinite(value) ? value * 1_000_000 : null;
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
