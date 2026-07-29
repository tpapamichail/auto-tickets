import { Injectable, Logger } from '@nestjs/common';

import {
  sanitizeSingleLine,
  sanitizeSubject,
  sanitizeSummary,
} from '../../common/text/sanitizer';
import { textToHtml } from '../../common/text/text-to-html';
import { requireSetting } from '../../config/settings.types';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import { CreateContactInput } from '../../zoho/desk/dto/contact.dto';
import { ZohoDeskClient } from '../../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import {
  ClassificationResult,
  Decision,
  MailMessageSummary,
  PipelineContext,
} from '../pipeline.types';

/** Το υποσύνολο των ρυθμίσεων που χρειάζεται το stage — τίποτα άλλο. */
export type ActStageSettings = Pick<
  SettingsSnapshot,
  | 'shadowMode'
  | 'zohoDeskDefaultDepartmentId'
  | 'zohoMailReviewFolderId'
  | 'zohoMailTicketedFolderId'
  | 'zohoMailSkippedFolderId'
>;

/** Tag του D6 — μόνο σήμανση, το priority μένει αυτό που έκρινε το LLM. */
export const CREDENTIALS_TAG = 'contains-credentials';

/**
 * Τα συνημμένα **δεν** μεταφέρονται (non-goal). Το tag υπάρχει ώστε ο agent
 * να ξέρει ότι το πρωτότυπο email είχε αρχεία και να τα ζητήσει αν χρειαστεί —
 * αλλιώς η πληροφορία χάνεται αθόρυβα.
 */
export const ATTACHMENT_TAG = 'has-attachment';

/**
 * Το `description` του Desk είναι υποχρεωτικό string. Όταν δεν υπάρχει ούτε
 * κείμενο ούτε περίληψη, στέλνουμε αυτό — ποτέ `undefined` και ποτέ κενό:
 * ένα ticket χωρίς σώμα μοιάζει με bug του Desk αντί για ελλιπή ανάκτηση.
 */
export const DESCRIPTION_FALLBACK =
  '(Το περιεχόμενο του email δεν ανακτήθηκε — δείτε το πρωτότυπο μήνυμα στο Zoho Mail.)';

/** Όριο μήκους για ονόματα επαφής· ό,τι έρχεται από header είναι untrusted. */
const CONTACT_NAME_MAX_LENGTH = 80;

/**
 * Μη μοιραίες αστοχίες. Καταγράφονται ως **κωδικοί** (ποτέ περιεχόμενο
 * email) και ταξιδεύουν στο `ActResult`, ώστε το finalize (T22) και οι
 * μετρικές (T24) να τις βλέπουν χωρίς να χρειάζεται parsing των logs.
 */
export const ACT_WARNINGS = [
  'THREAD_MAP_WRITE_FAILED',
  'FOLDER_NOT_CONFIGURED',
  'MOVE_FAILED',
  'TAG_ASSOCIATE_FAILED',
  'MARK_READ_FAILED',
] as const;

export type ActWarning = (typeof ACT_WARNINGS)[number];

/**
 * Τι έκανε (ή τι **θα** έκανε) το act stage. Ό,τι χρειάζεται το finalize
 * (T22) για να γράψει το `processed_messages` βρίσκεται εδώ:
 *
 * - `executed: false` σημαίνει **αποκλειστικά** shadow mode· το finalize
 *   γράφει `shadowMode: !result.executed` και το status που θα έμπαινε.
 * - `wouldBe` υπάρχει **μόνο** όταν `executed === false` — είναι η απόφαση
 *   αυτούσια, ώστε η αναφορά shadow (T23) να μη χρειάζεται δεύτερη πηγή.
 * - `deskTicketId` γεμίζει και στο `CREATE_TICKET` (νέο ticket) και στο
 *   `APPEND_TO_TICKET` (υπάρχον), ώστε το finalize να γράφει ένα πεδίο.
 * - `warnings` = ό,τι πήγε στραβά **χωρίς** να ακυρώσει την ενέργεια.
 *
 * Η **μετακίνηση** δεν εκπροσωπείται εδώ: από το T22 είναι ξεχωριστό βήμα που
 * τρέχει μετά την εγγραφή στο Mongo και επιστρέφει `MoveResult`.
 */
export interface ActResult {
  readonly executed: boolean;
  readonly wouldBe?: Decision;
  readonly deskTicketId?: string;
  readonly contactId?: string;
  readonly warnings?: readonly ActWarning[];
}

/**
 * Το αποτέλεσμα της **μετακίνησης**, που είναι ξεχωριστό βήμα από την
 * εκτέλεση της απόφασης (δες `moveForDecision`). `moved: false` χωρίς
 * `warning` σημαίνει «δεν έπρεπε να γίνει μετακίνηση» — αποκλειστικά shadow
 * mode πλέον: και οι τέσσερις αποφάσεις καταλήγουν κάπου (review, ticketed
 * ή skipped) όταν το shadow mode είναι κλειστό.
 *
 * `moved: true` **μπορεί να συνυπάρχει** με `warning`: μετά από επιτυχή
 * μετακίνηση το μήνυμα σημαίνεται και ως διαβασμένο· αν αυτό το δεύτερο βήμα
 * αποτύχει, η μετακίνηση παραμένει επιτυχής (`moved: true`) και το
 * `warning` γίνεται `'MARK_READ_FAILED'`.
 */
export interface MoveResult {
  readonly moved: boolean;
  readonly folderId?: string;
  readonly warning?: ActWarning;
}

/**
 * Η εκτέλεση της απόφασης — και **το μοναδικό σημείο σε ολόκληρο το
 * codebase που ελέγχει το `SHADOW_MODE`**.
 *
 * Ο guard είναι η πρώτη γραμμή της `execute()` και δεν υπάρχει δεύτερος:
 * κάθε πραγματική εγγραφή (Desk, Mail, `thread_ticket_map`) περνά από εδώ,
 * οπότε ένα `if` αρκεί για να εγγυηθεί ότι σε shadow mode δεν αγγίζεται
 * τίποτα έξω. Αν κάποια στιγμή φανεί ότι χρειάζεται `if (shadowMode)` αλλού,
 * λάθος έχει το πλάνο, όχι ο κανόνας.
 *
 * Δύο επιλογές που δεν είναι προφανείς:
 *
 * 1. **Καμία αποτυχία δευτερεύουσας ενέργειας δεν ακυρώνει την κύρια.** Η
 *    εγγραφή του `thread_ticket_map` και η μετακίνηση του email γίνονται
 *    μετά την αμετάκλητη ενέργεια στο Desk· αν σκάσουν, το ticket υπάρχει
 *    ήδη. Επιστρέφουμε επιτυχία με `warning` — αλλιώς το finalize δεν θα
 *    έτρεχε ποτέ και το μήνυμα θα έμενε χωρίς status στη Mongo.
 * 2. **Το `bodyText` πάει στο Desk χωρίς sanitizer, αλλά όχι αυτούσιο.** Έχει
 *    ήδη περάσει από το `htmlToText` του normalize stage, οπότε markup δεν
 *    επιβιώνει· ένα δεύτερο πέρασμα από τον sanitizer θα κατέστρεφε ακριβώς
 *    το τεχνικό περιεχόμενο (logs, snippets, `a < b`) που χρειάζεται ο agent.
 *    Ο sanitizer εφαρμόζεται σε ό,τι παρήγαγε το **LLM** ή ό,τι ήρθε από
 *    header — subject, περίληψη, όνομα επαφής. Το `bodyText` περνά αντ' αυτού
 *    από τον `textToHtml` (βλ. `buildDescription`), γιατί το Desk αποδίδει το
 *    `description`/`content` ως HTML: χωρίς αυτό το βήμα οι αλλαγές γραμμής
 *    θα χάνονταν (το `\n` είναι whitespace σε HTML) και ένα ωμό `<`/`&` στο
 *    κείμενο του πελάτη θα ερμηνευόταν ως markup αντί να εμφανιστεί.
 */
@Injectable()
export class ActStage {
  private readonly logger = new Logger(ActStage.name);

  constructor(
    private readonly desk: ZohoDeskClient,
    private readonly mail: ZohoMailClient,
    private readonly threadTicketMap: ThreadTicketMapRepository,
  ) {}

  /**
   * Οι ρυθμίσεις διαβάζονται **μόνο** από `ctx.settings`: η pipeline παίρνει
   * ένα immutable snapshot ανά job και το κουβαλά το ίδιο το context (D17,
   * T30). Ένα δικό του `await settingsService.snapshot()` μέσα στο stage θα
   * επέτρεπε στο `SHADOW_MODE` να αλλάξει ανάμεσα στην εκτέλεση της απόφασης
   * και στη μετακίνηση του email.
   */
  async execute(ctx: PipelineContext, decision: Decision): Promise<ActResult> {
    const settings = ctx.settings;

    // ── Ο shadow guard. Ένα σημείο, στην κορυφή, χωρίς εξαιρέσεις. ──
    if (this.isShadowMode(settings)) {
      this.log(ctx, `shadow mode — καμία ενέργεια για ${decision.kind}`);
      return { executed: false, wouldBe: decision };
    }

    switch (decision.kind) {
      case 'CREATE_TICKET':
        return this.createTicket(ctx, decision.classification, settings);
      case 'APPEND_TO_TICKET':
        return this.appendToTicket(ctx, decision.deskTicketId);
      // Καμία ενέργεια προς τα έξω: το μόνο που χρειάζονται είναι μετακίνηση,
      // και αυτή γίνεται στο finalize — **μετά** την εγγραφή του Mongo.
      case 'NEEDS_REVIEW':
      case 'SKIP':
        return Promise.resolve({ executed: true });
      default:
        return assertNever(decision);
    }
  }

  /**
   * Η μετακίνηση του email, ως **ξεχωριστό βήμα** που καλεί το finalize stage
   * αφού έχει γράψει το `processed_messages`.
   *
   * Γιατί δεν γίνεται μέσα στο `execute()`, όπου θα ήταν φυσικότερη: η σειρά
   * «Mongo πρώτα, φάκελος μετά» είναι ρητή απαίτηση της αρχιτεκτονικής, και ο
   * λόγος φαίνεται στο σενάριο κατάρρευσης — email που έφυγε από το inbox με
   * τη Mongo να λέει ακόμη `CLAIMED` είναι αόρατο και στον άνθρωπο και στην
   * αναφορά. Το αντίστροφο (status γραμμένο, email στο inbox) δεν χάνει
   * τίποτα. Ο μόνος τρόπος να τηρηθεί η σειρά είναι η μετακίνηση να μην
   * ανήκει στο ίδιο βήμα με την εκτέλεση της απόφασης.
   *
   * Ο shadow guard επαναλαμβάνεται εδώ **επίτηδες**: αυτή η μέθοδος είναι
   * δεύτερη δημόσια είσοδος προς το Zoho Mail, και ο κανόνας «το act stage
   * είναι το μοναδικό σημείο ελέγχου του SHADOW_MODE» αφορά το stage, όχι μια
   * συγκεκριμένη γραμμή. Και οι δύο είσοδοι περνούν από το ίδιο `isShadowMode()`.
   *
   * Οι ρυθμίσεις έρχονται από `ctx.settings`, ίδιο snapshot με το `execute()`
   * — καλούνται και οι δύο μέσα στο ίδιο job, άρα δεν υπάρχει περιθώριο να
   * δουν διαφορετική τιμή.
   */
  async moveForDecision(
    ctx: PipelineContext,
    decision: Decision,
  ): Promise<MoveResult> {
    const settings = ctx.settings;

    if (this.isShadowMode(settings)) {
      this.log(ctx, `shadow mode — καμία μετακίνηση για ${decision.kind}`);
      return { moved: false };
    }

    switch (decision.kind) {
      case 'NEEDS_REVIEW':
        return this.move(ctx, 'review', settings);
      case 'SKIP':
        return this.move(ctx, 'skipped', settings);
      // Κάθε μήνυμα καταλήγει σε φάκελο, ώστε το inbox να αδειάζει — το ότι
      // υπάρχει ήδη αντίγραφο στο Desk δεν είναι πια λόγος να μείνει στη θέση
      // του.
      case 'CREATE_TICKET':
      case 'APPEND_TO_TICKET':
        return this.move(ctx, 'ticketed', settings);
      default:
        return assertNever(decision);
    }
  }

  // ── CREATE_TICKET ────────────────────────────────────────────

  private async createTicket(
    ctx: PipelineContext,
    classification: ClassificationResult,
    settings: ActStageSettings,
  ): Promise<ActResult> {
    // Πριν από κάθε I/O: χωρίς department το ticket δεν έχει πού να πάει, και
    // κενό id θα το απέρριπτε το Desk αφού είχε ήδη δημιουργηθεί η επαφή.
    const departmentId = requireSetting(
      settings,
      'zohoDeskDefaultDepartmentId',
    );

    const contactId = await this.resolveContactId(ctx.summary);

    const ticket = await this.desk.createTicket({
      // D3 — ένα department, από τις ρυθμίσεις· δεν το αποφασίζει το LLM.
      departmentId,
      contactId,
      subject: sanitizeSubject(classification.suggestedSubject),
      description: buildDescription(ctx, classification),
      // D13 — το enum ταιριάζει ήδη με το picklist· καμία μετάφραση.
      priority: classification.priority,
    });

    this.log(
      ctx,
      `δημιουργήθηκε ticket deskTicketId=${ticket.id} contactId=${contactId}`,
    );

    const tagWarnings = await this.associateTags(
      ctx,
      ticket.id,
      buildTags(ctx.summary, classification),
    );
    const threadWarnings = await this.rememberThread(ctx, ticket.id, contactId);
    const warnings = [...tagWarnings, ...threadWarnings];

    return {
      executed: true,
      deskTicketId: ticket.id,
      contactId,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /**
   * Η ανάθεση tags γίνεται με **δεύτερη κλήση**, μετά τη δημιουργία του
   * ticket (το `POST /api/v1/tickets` δεν δέχεται `tags` — 422, επιβεβαιωμένο
   * ζωντανά) — και δεν επιτρέπεται να την ακυρώσει: το ticket υπάρχει ήδη.
   * Ίδιο pattern με το {@link rememberThread}: χαμένο tag είναι ανεκτό false
   * negative, χαμένο ticket όχι.
   */
  private async associateTags(
    ctx: PipelineContext,
    deskTicketId: string,
    tags: readonly string[],
  ): Promise<ActWarning[]> {
    try {
      await this.desk.associateTags(deskTicketId, tags);
      return [];
    } catch (error) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Η ανάθεση tags απέτυχε ` +
          `(${describe(error)}) — το ticket ${deskTicketId} υπάρχει ήδη, τα tags λείπουν.`,
      );
      return ['TAG_ASSOCIATE_FAILED'];
    }
  }

  /** Βρες ή δημιούργησε — η απόφαση ανήκει εδώ, όχι στον client (T10). */
  private async resolveContactId(summary: MailMessageSummary): Promise<string> {
    const existing = await this.desk.findContactByEmail(summary.fromAddress);

    if (existing !== null) {
      return existing.id;
    }

    const created = await this.desk.createContact(buildContactInput(summary));
    return created.id;
  }

  /**
   * Η εγγραφή του map γίνεται **μετά** τη δημιουργία του ticket και δεν
   * επιτρέπεται να την ακυρώσει: το ticket υπάρχει ήδη. Χαμένο map σημαίνει
   * ότι η επόμενη απάντηση στο thread θα ανοίξει δεύτερο ticket — ανεκτό
   * false positive, σε αντίθεση με το χαμένο αίτημα.
   */
  private async rememberThread(
    ctx: PipelineContext,
    deskTicketId: string,
    contactId: string,
  ): Promise<ActWarning[]> {
    try {
      await this.threadTicketMap.upsert({
        // Ποτέ κενό: κενό κλειδί θα ταίριαζε με κάθε άλλο μήνυμα χωρίς νήμα
        // και θα κολλούσε άσχετες συζητήσεις στο ίδιο ticket.
        zohoThreadId: ctx.threadId ?? ctx.zohoMessageId,
        deskTicketId,
        contactId,
      });
      return [];
    } catch (error) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Η εγγραφή στο thread_ticket_map απέτυχε ` +
          `(${describe(error)}) — το ticket ${deskTicketId} υπάρχει ήδη, η επόμενη ` +
          'απάντηση στο thread θα ανοίξει δεύτερο ticket.',
      );
      return ['THREAD_MAP_WRITE_FAILED'];
    }
  }

  // ── APPEND_TO_TICKET ─────────────────────────────────────────

  private async appendToTicket(
    ctx: PipelineContext,
    deskTicketId: string,
  ): Promise<ActResult> {
    await this.desk.addComment(deskTicketId, buildDescription(ctx));
    this.log(ctx, `προστέθηκε σχόλιο στο deskTicketId=${deskTicketId}`);

    return { executed: true, deskTicketId };
  }

  // ── Μετακίνηση email (καλείται και για τις τέσσερις αποφάσεις) ──

  /**
   * Μετακίνηση του email σε φάκελο ανάλογα με την απόφαση — αυτή η μέθοδος
   * δεν κάνει ποτέ **καμία** ενέργεια στο Desk, ό,τι κι αν προηγήθηκε στο
   * `execute()`. Κάθε μήνυμα καταλήγει κάπου (review/ticketed/skipped),
   * ώστε το inbox να αδειάζει· δεν υπάρχει πια απόφαση που να αφήνει το
   * μήνυμα εκεί που ήταν εκτός από τις δύο αστοχίες παρακάτω.
   *
   * Δύο αστοχίες αντιμετωπίζονται ίδια, γιατί έχουν την ίδια σωστή έκβαση:
   * το μήνυμα μένει εκεί που είναι, δηλαδή ορατό σε άνθρωπο.
   *
   * - **Το folder id λείπει** (ανοιχτό blocker στο `plan/README.md`): δεν
   *   στέλνουμε κενό `destfolderId` στο Zoho — θα ήταν είτε σφάλμα είτε,
   *   χειρότερα, μετακίνηση σε λάθος φάκελο. Log `error`, καμία κλήση.
   * - **Η κλήση αποτυγχάνει**: το Mongo είναι η πηγή αλήθειας, όχι ο
   *   φάκελος (ARCHITECTURE.md). Log `warn` και συνεχίζουμε, ώστε το
   *   finalize να προλάβει να γράψει το status.
   *
   * Μετά από **επιτυχή** μετακίνηση το μήνυμα σημαίνεται και ως διαβασμένο
   * (`markAsRead`) — ζητούμενο του χρήστη, ώστε ένα μήνυμα που έφυγε από το
   * inbox να μην εμφανίζεται αδιάβαστο στον επόμενο φάκελο. Η σειρά είναι
   * ρητά **μετά** τη μετακίνηση: αν αυτή αποτύχει, το μήνυμα μένει στο inbox
   * αδιάβαστο και ορατό σε άνθρωπο. Αποτυχία του `markAsRead` δεν ακυρώνει
   * τη μετακίνηση — επιστρέφουμε `moved: true` με `warning:
   * 'MARK_READ_FAILED'`, ίδιο pattern με τις υπόλοιπες δευτερεύουσες
   * ενέργειες του stage.
   */
  private async move(
    ctx: PipelineContext,
    target: 'review' | 'ticketed' | 'skipped',
    settings: ActStageSettings,
  ): Promise<MoveResult> {
    const folderId = this.folderId(target, settings);

    if (folderId === null) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Δεν υπάρχει ρυθμισμένος φάκελος ${target} — ` +
          'το μήνυμα παραμένει στο inbox, ορατό σε άνθρωπο.',
      );
      return { moved: false, warning: 'FOLDER_NOT_CONFIGURED' };
    }

    try {
      await this.mail.moveToFolder(ctx.summary.messageId, folderId);
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η μετακίνηση στον φάκελο ${target} απέτυχε ` +
          `(${describe(error)}) — το status δεν αλλάζει.`,
      );
      return { moved: false, warning: 'MOVE_FAILED' };
    }

    this.log(ctx, `το μήνυμα μετακινήθηκε σε ${target} (${folderId})`);

    try {
      await this.mail.markAsRead(ctx.summary.messageId);
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η σήμανση ως διαβασμένο απέτυχε ` +
          `(${describe(error)}) — η μετακίνηση στον φάκελο ${target} έγινε κανονικά.`,
      );
      return { moved: true, folderId, warning: 'MARK_READ_FAILED' };
    }

    return { moved: true, folderId };
  }

  /** `null` όταν το id λείπει, είναι κενό ή η ανάγνωση πετάει. */
  private folderId(
    target: 'review' | 'ticketed' | 'skipped',
    settings: ActStageSettings,
  ): string | null {
    try {
      const value = ((): string | undefined => {
        switch (target) {
          case 'review':
            return settings.zohoMailReviewFolderId;
          case 'ticketed':
            return settings.zohoMailTicketedFolderId;
          case 'skipped':
            return settings.zohoMailSkippedFolderId;
        }
      })();

      return typeof value === 'string' && value.trim() !== '' ? value : null;
    } catch {
      return null;
    }
  }

  // ── Υποδομή ──────────────────────────────────────────────────

  /**
   * **Fail safe.** Αν το `shadowMode` δεν διαβάζεται (snapshot που πετάει,
   * ρυθμίσεις που δεν φορτώθηκαν) ή δεν είναι boolean, το stage θεωρεί ότι
   * είμαστε σε shadow mode. Άγνωστη ρύθμιση δεν επιτρέπεται ποτέ να
   * καταλήξει σε πραγματικές εγγραφές προς το Desk.
   */
  private isShadowMode(settings: ActStageSettings): boolean {
    try {
      return settings.shadowMode !== false;
    } catch {
      this.logger.error(
        'Το shadowMode δεν διαβάζεται — το act stage μένει σε shadow mode.',
      );
      return true;
    }
  }

  /** Κάθε γραμμή φέρει το `zohoMessageId` — ποτέ περιεχόμενο email. */
  private log(ctx: PipelineContext, message: string): void {
    this.logger.log(`[${ctx.zohoMessageId}] ${message}`);
  }
}

/**
 * `[category]` (D4 — ποτέ ως πεδίο του ticket) + οι προαιρετικές σημάνσεις.
 * Το priority **δεν** επηρεάζεται από καμία από αυτές (D6).
 */
function buildTags(
  summary: MailMessageSummary,
  classification: ClassificationResult,
): string[] {
  const tags: string[] = [classification.category];

  if (classification.containsCredentials) {
    tags.push(CREDENTIALS_TAG);
  }

  if (summary.hasAttachment === true) {
    tags.push(ATTACHMENT_TAG);
  }

  return tags;
}

/**
 * Το **πλήρες, μη redacted** κείμενο — αυτό είναι το αντίθετο από ό,τι πάει
 * στο LLM και είναι σκόπιμο: ο agent υποστήριξης πρέπει να δει τα πάντα.
 *
 * Όταν λείπει (απέτυχε το fetch), πέφτουμε στην περίληψη του LLM — που,
 * επειδή είναι output μοντέλου, περνά υποχρεωτικά από τον sanitizer.
 *
 * **Κάθε** τιμή που επιστρέφει αυτή η συνάρτηση — bodyText, περίληψη ή
 * `DESCRIPTION_FALLBACK` — περνά στο τέλος από `textToHtml`, στο ενιαίο αυτό
 * σημείο πριν φύγει προς το Desk (createTicket description, addComment
 * content). Δύο λόγοι να είναι ένα σημείο και όχι σε κάθε caller: το Desk
 * αποδίδει και τα δύο πεδία ως HTML — χωρίς τη μετατροπή οι αλλαγές γραμμής
 * του `bodyText` (untrusted, μη-λογοκριμένο περιεχόμενο πελάτη) θα χάνονταν
 * και ταυτόχρονα ένα ωμό `<script>`/`&`/quote στο κείμενο θα περνούσε ως
 * markup στο Desk (XSS στο UI του agent) αν δεν γινόταν escape πρώτα. Ο
 * `ZohoDeskClient` παραμένει χαζός μεταφορέας — δεν ξέρει τίποτα για HTML.
 */
function buildDescription(
  ctx: PipelineContext,
  classification?: ClassificationResult,
): string {
  const body = ctx.bodyText;

  if (typeof body === 'string' && body.trim() !== '') {
    return textToHtml(body);
  }

  const summary =
    classification === undefined
      ? ''
      : sanitizeSummary(classification.summary).trim();

  return textToHtml(summary !== '' ? summary : DESCRIPTION_FALLBACK);
}

/**
 * Το Desk απαιτεί επώνυμο. Το `fromName` έρχεται από header, άρα untrusted:
 * περνά από τον sanitizer πριν φύγει προς άλλο API. Όταν λείπει, χρησιμοποιείται
 * το local part του email — ποτέ κενό όνομα.
 */
function buildContactInput(summary: MailMessageSummary): CreateContactInput {
  const name = sanitizeSingleLine(
    summary.fromName ?? '',
    CONTACT_NAME_MAX_LENGTH,
  );
  const parts = name.split(' ').filter((part) => part !== '');

  if (parts.length === 0) {
    return {
      email: summary.fromAddress,
      lastName: localPart(summary.fromAddress),
    };
  }

  if (parts.length === 1) {
    return { email: summary.fromAddress, lastName: parts[0] };
  }

  return {
    email: summary.fromAddress,
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

function localPart(email: string): string {
  const at = email.indexOf('@');
  const local = at > 0 ? email.slice(0, at) : email;
  return local !== '' ? local : email;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά δεδομένα του μηνύματος. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}

/** Εξαντλητικός έλεγχος: νέο `kind` στο `Decision` → σφάλμα μεταγλώττισης. */
function assertNever(decision: never): never {
  throw new Error(
    `Άγνωστος τύπος απόφασης: ${JSON.stringify((decision as Decision).kind)}`,
  );
}
