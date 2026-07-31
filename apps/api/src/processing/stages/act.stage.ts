import { Injectable, Logger } from '@nestjs/common';
import type { SkippedRule } from '@auto-tickets/shared';

import { extractAttachments } from '../../common/mime/extract-attachments';
import {
  sanitizeSingleLine,
  sanitizeSubject,
  sanitizeSummary,
} from '../../common/text/sanitizer';
import { textToHtml } from '../../common/text/text-to-html';
import {
  DISPOSITION_TARGETS,
  dispositionOf,
  dispositionUsesFolder,
  dispositionUsesLabel,
  requireSetting,
} from '../../config/settings.types';
import type {
  Disposition,
  DispositionOutcome,
  SettingsSnapshot,
} from '../../config/settings.types';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import { CreateContactInput } from '../../zoho/desk/dto/contact.dto';
import { ZohoDeskClient } from '../../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import {
  AcceptedAttachment,
  RejectedAttachment,
  applyAttachmentPolicy,
  buildAttachmentNotice,
  buildUploadFailureNotice,
} from '../attachment-policy';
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
  // D29 — δοκιμαστική λειτουργία: το Desk μένει άθικτο, το Mail όχι.
  | 'deskWritesEnabled'
  | 'zohoDeskDefaultDepartmentId'
  | 'zohoDeskDepartments'
  // D31 — η αντιστοίχιση `key` → τιμή του picklist `priority` του Desk. Κενή
  // λίστα σημαίνει «όπως το D13»: η τιμή περνά αυτούσια.
  | 'zohoDeskPriorities'
  // Οι τρεις εκβάσεις του D24: τι γίνεται, και πού. Μένει `Pick` — το stage
  // βλέπει μόνο ό,τι χρειάζεται.
  | 'zohoMailReviewDisposition'
  | 'zohoMailReviewFolderId'
  | 'zohoMailReviewLabelId'
  | 'zohoMailTicketedDisposition'
  | 'zohoMailTicketedFolderId'
  | 'zohoMailTicketedLabelId'
  | 'zohoMailSkippedDisposition'
  | 'zohoMailSkippedFolderId'
  | 'zohoMailSkippedLabelId'
  // Οι κανόνες τακτοποίησης του D28: η έκβασή τους υπερισχύει της
  // προεπιλεγμένης skipped όταν το SKIP κουβαλά `skippedRuleKey`.
  | 'zohoMailSkippedRules'
>;

/** Tag του D6 — μόνο σήμανση, το priority μένει αυτό που έκρινε το LLM. */
export const CREDENTIALS_TAG = 'contains-credentials';

/**
 * Σήμανση ότι το πρωτότυπο email είχε αρχεία, ώστε να φιλτράρονται τέτοια
 * tickets με μια ματιά.
 *
 * Μπαίνει είτε το δηλώσει το Zoho (`summary.hasAttachment`) είτε το βρούμε
 * **εμείς** στο RFC822. Η δεύτερη πηγή δεν είναι πλεονασμός: επιβεβαιώθηκε
 * ζωντανά ότι το Zoho **δεν** μετρά τις inline εικόνες ως συνημμένα (το
 * `attachmentinfo` επέστρεψε 2 από 3 parts), οπότε ένα email με μόνο inline
 * εικόνα φτάνει εδώ με `hasAttachment=false`.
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
 * Το ticket δεν έχει πού να πάει: η λίστα `zohoDeskDepartments` (T37) είναι
 * μη κενή, αλλά το `classification.department` που επέστρεψε το μοντέλο (T38)
 * λείπει ή δεν αντιστοιχεί σε καμία γραμμή της.
 *
 * Στην πράξη αδύνατο (D20): το enum που βλέπει το μοντέλο χτίζεται από την
 * **ίδια** λίστα, μέσα από το ίδιο immutable snapshot του job (D17), και το
 * `safeParse` του classifier απορρίπτει κάθε τιμή εκτός enum πριν φτάσει
 * ποτέ εδώ. Αυτό το σφάλμα είναι δίχτυ ασφαλείας για την περίπτωση που
 * κάποιος μελλοντικά σπάσει αυτή τη σύζευξη (π.χ. δύο διαφορετικά snapshots
 * settings ανάμεσα στο `llm` και στο `act` stage) — γι' αυτό το μήνυμα λέει
 * ρητά ότι **schema και ρύθμιση αποκλίνουν**, όχι απλώς «άγνωστο τμήμα»:
 * είναι bug, όχι δεδομένα χρήστη.
 *
 * Ποτέ σιωπηλό fallback στο προεπιλεγμένο τμήμα εδώ: ένα ticket στο λάθος
 * τμήμα που κανείς δεν ξέρει ότι είναι λάθος είναι χειρότερο από ένα ticket
 * που πάει σε review. Το pipeline μετατρέπει την αστοχία του stage σε
 * `NEEDS_REVIEW` (υπάρχον μηχανισμό, βλ. e2e), άρα το μήνυμα καταλήγει πάντα
 * σε ανθρώπινο μάτι.
 */
export class DepartmentMismatchError extends Error {
  constructor(readonly department: string | undefined) {
    super(
      `Το τμήμα "${department ?? '(κενό)'}" που επέστρεψε το μοντέλο δεν ` +
        'αντιστοιχεί σε καμία γραμμή του zohoDeskDepartments — schema και ' +
        'ρύθμιση αποκλίνουν.',
    );
    this.name = 'DepartmentMismatchError';
  }
}

/**
 * Το ticket δεν έχει προτεραιότητα να δηλώσει: η λίστα `zohoDeskPriorities`
 * (T75) είναι μη κενή, αλλά το `classification.priority` που επέστρεψε το
 * μοντέλο (T77) δεν αντιστοιχεί σε καμία γραμμή της.
 *
 * Ίδιο σχήμα και ίδιος λόγος ύπαρξης με το {@link DepartmentMismatchError}:
 * enum και λίστα βγαίνουν από το **ίδιο** immutable snapshot του job (D17),
 * οπότε στην πράξη είναι δίχτυ για μελλοντική ρωγμή στη σύζευξη.
 *
 * **Ποτέ σιωπηλό fallback** στην πρώτη τιμή ή σε προεπιλογή (D31): η
 * ασυμφωνία σημαίνει ότι το μοντέλο αγνόησε το structured output (το γνωστό
 * τίμημα του D10), και αυτό είναι ήδη λόγος ανθρώπινου ελέγχου — όχι λόγος να
 * μαντέψουμε. Το μήνυμα λέει **ποιο** key γύρισε το μοντέλο και **ποια** ήταν
 * διαθέσιμα, ώστε ο άνθρωπος που θα το δει να μη χρειάζεται δεύτερη πηγή.
 */
export class PriorityMismatchError extends Error {
  constructor(
    readonly priority: string | undefined,
    readonly availableKeys: readonly string[],
  ) {
    super(
      `Η προτεραιότητα "${priority ?? '(κενό)'}" που επέστρεψε το μοντέλο δεν ` +
        'αντιστοιχεί σε καμία γραμμή του zohoDeskPriorities (διαθέσιμα: ' +
        `${availableKeys.join(', ')}) — schema και ρύθμιση αποκλίνουν.`,
    );
    this.name = 'PriorityMismatchError';
  }
}

/**
 * Μη μοιραίες αστοχίες. Καταγράφονται ως **κωδικοί** (ποτέ περιεχόμενο
 * email) και ταξιδεύουν στο `ActResult`, ώστε το finalize (T22) και οι
 * μετρικές (T24) να τις βλέπουν χωρίς να χρειάζεται parsing των logs.
 */
export const ACT_WARNINGS = [
  'THREAD_MAP_WRITE_FAILED',
  'FOLDER_NOT_CONFIGURED',
  'MOVE_FAILED',
  /** Συμμετρικά με τα δύο από πάνω, για το σκέλος της ετικέτας (D24). */
  'LABEL_NOT_CONFIGURED',
  'LABEL_FAILED',
  'TAG_ASSOCIATE_FAILED',
  'MARK_READ_FAILED',
  /**
   * D28 — το SKIP κουβαλούσε `skippedRuleKey` που δεν αντιστοιχεί σε κανέναν
   * κανόνα του snapshot. Η έκβαση πέφτει στην προεπιλεγμένη των skipped:
   * λάθος τακτοποίηση ενός email που σωστά δεν έγινε ticket διορθώνεται με
   * ένα κλικ, ενώ μια εξαίρεση θα ξόδευε ανθρώπινο μάτι σε θόρυβο.
   */
  'SKIPPED_RULE_NOT_FOUND',
  /**
   * D29 — **το μόνο warning αυτού του πίνακα που δεν είναι αστοχία**. Δεν πήγε
   * τίποτα στραβά: ο χειριστής έκλεισε ρητά τις εγγραφές προς το Desk, και το
   * μήνυμα έτρεξε ολόκληρη την pipeline χωρίς να αποκτήσει ticket. Όποιος
   * διαβάζει τον κωδικό ως σφάλμα θα ψάξει βλάβη που δεν υπάρχει.
   *
   * Το ρητό ίχνος στη Mongo δεν είναι αυτό: τα warnings μένουν στα logs, ενώ
   * το `deskWritesEnabled` του {@link ActResult} γράφεται στο
   * `processed_messages` (δες το σχόλιό του για το γιατί χρειάζεται πεδίο).
   */
  'DESK_WRITES_DISABLED',
  /** Το `getOriginalMessage` του act stage απέτυχε — ticket χωρίς συνημμένα. */
  'ATTACHMENT_FETCH_FAILED',
  /** Ένα ή περισσότερα αρχεία δεν ανέβηκαν· τα υπόλοιπα ανέβηκαν κανονικά. */
  'ATTACHMENT_UPLOAD_FAILED',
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
 * - `deskWritesEnabled` = τι ίσχυε (D29). **Ποτέ optional**: το finalize το
 *   γράφει αυτούσιο στο `processed_messages` και δεν επιτρέπεται να μαντεύει.
 *   Τίθεται σε **κάθε** μονοπάτι — μαζί και στο shadow mode, όπου γράφεται η
 *   τιμή της ρύθμισης όπως ήταν· ίσχυε, απλώς δεν έφτασε να μετρήσει. Χωρίς
 *   αυτό το πεδίο ένα `TICKETED` με `deskTicketId: null` θα ήταν για πάντα
 *   αδιάκριτο από αποτυχία του Desk, αφού τα `warnings` μένουν στα logs.
 *
 * Η **έκβαση** (μετακίνηση, ετικέτα ή και τα δύο — D24) δεν εκπροσωπείται εδώ:
 * από το T22 είναι ξεχωριστό βήμα που τρέχει μετά την εγγραφή στο Mongo και
 * επιστρέφει `DispositionResult`.
 */
export interface ActResult {
  readonly executed: boolean;
  readonly deskWritesEnabled: boolean;
  readonly wouldBe?: Decision;
  readonly deskTicketId?: string;
  readonly contactId?: string;
  readonly warnings?: readonly ActWarning[];
}

/** Τα σκέλη που μπορεί να εκτελέσει μια έκβαση (D24). */
export type DispositionAction = 'move' | 'label';

/**
 * Το αποτέλεσμα της **έκβασης**, που είναι ξεχωριστό βήμα από την εκτέλεση
 * της απόφασης (δες `disposeOf`).
 *
 * Δεν λέγεται `moved` και δεν είναι boolean, επειδή η μέθοδος **μπορεί πλέον
 * να μη μετακινήσει τίποτα** και να έχει κάνει τη δουλειά της σωστά (D24,
 * disposition `label`). Ένα `moved: false` που σημαίνει επιτυχία θα ήταν
 * παγίδα για τον επόμενο αναγνώστη.
 *
 * Τα `applied` **μπορούν να συνυπάρχουν** με `warnings`: μετά από επιτυχή
 * μετακίνηση το μήνυμα σημαίνεται και ως διαβασμένο· αν αυτό το δεύτερο βήμα
 * αποτύχει, η μετακίνηση παραμένει επιτυχής και προστίθεται
 * `'MARK_READ_FAILED'`.
 *
 * Ο **πληθυντικός** του `warnings` δεν είναι καλλωπισμός: σε `both` μπορούν να
 * αποτύχουν και τα δύο σκέλη ανεξάρτητα, και ένα μοναδικό warning θα έκρυβε
 * το άλλο.
 */
export interface DispositionResult {
  /** Τι όντως έγινε — κενό όταν shadow mode ή όταν όλα απέτυχαν. */
  readonly applied: readonly DispositionAction[];
  readonly folderId?: string;
  readonly labelId?: string;
  readonly warnings?: readonly ActWarning[];
}

/**
 * Πότε σημαίνεται το μήνυμα ως διαβασμένο. Δύο πολιτικές, γιατί το D28
 * αποκλίνει **ρητά** από το D24 και μόνο για τους κανόνες:
 *
 * - `after-move` — η προεπιλογή του D24: μόνο μετά από επιτυχή μετακίνηση,
 *   ποτέ σε σκέτη ετικέτα. Ισχύει για κάθε έκβαση χωρίς κανόνα.
 * - `when-complete` — ο κανόνας το ζήτησε ρητά (`markAsRead: true`): μετά από
 *   **όλα** τα σκέλη που ζήτησε το disposition του, ακόμη και σε σκέτη
 *   ετικέτα. Μήνυμα που έμεινε στο inbox επειδή απέτυχε ένα σκέλος μένει και
 *   αδιάβαστο, άρα ορατό.
 * - `never` — ο κανόνας είπε `markAsRead: false`· καμία σήμανση, ό,τι κι αν
 *   πέτυχε.
 */
type MarkAsReadPolicy = 'after-move' | 'when-complete' | 'never';

/**
 * Οι **στόχοι μιας έκβασης**, από όποια πηγή κι αν προέρχονται: τις
 * προεπιλεγμένες ρυθμίσεις ανά έκβαση (D24) ή έναν κανόνα τακτοποίησης (D28).
 *
 * Υπάρχει ώστε το {@link ActStage.dispose} να είναι **ένα** σώμα λογικής και
 * όχι δύο αντίγραφα: η σειρά «ετικέτα πρώτα», η ανοχή σε απόντα id και η μη
 * μοιραία αποτυχία σκέλους δεν επιτρέπεται να αποκλίνουν ανάμεσα στις δύο
 * πηγές.
 */
interface DispositionPlan {
  /** Πώς λέγεται η έκβαση στα logs — έκβαση ή `skipped/<key>` του κανόνα. */
  readonly name: string;
  readonly disposition: Disposition;
  /** `null` = δεν έχει ρυθμιστεί· ποτέ δεν στέλνεται κενό id στο Zoho. */
  readonly folderId: string | null;
  readonly labelId: string | null;
  readonly markAsRead: MarkAsReadPolicy;
  /** Ό,τι πήγε στραβά **πριν** εκτελεστεί η έκβαση (π.χ. κανόνας που λείπει). */
  readonly warnings?: readonly ActWarning[];
}

/**
 * Ό,τι ξέρουμε για τα αρχεία του μηνύματος **πριν** γραφτεί οτιδήποτε στο
 * Desk: τι θα ανέβει, τι δεν θα ανέβει και γιατί, και το έτοιμο κείμενο που
 * το λέει στον agent. Το `notice` παράγεται εδώ και όχι στο σημείο χρήσης
 * ώστε description (νέο ticket) και σχόλιο (υπάρχον ticket) να λένε
 * υποχρεωτικά το ίδιο πράγμα.
 */
interface PreparedAttachments {
  readonly accepted: readonly AcceptedAttachment[];
  readonly rejected: readonly RejectedAttachment[];
  /** Η ανάκτηση του πρωτοτύπου απέτυχε — δεν ξέρουμε καν αν υπήρχαν αρχεία. */
  readonly fetchFailed: boolean;
  /** Plain text· ο `buildDescription` το ενώνει με το σώμα και κάνει escape. */
  readonly notice: string;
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
 *    εγγραφή του `thread_ticket_map` και η έκβαση του email γίνονται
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
   * και στην έκβαση του email.
   */
  async execute(ctx: PipelineContext, decision: Decision): Promise<ActResult> {
    const settings = ctx.settings;

    // ── Ο shadow guard. Ένα σημείο, στην κορυφή, χωρίς εξαιρέσεις. ──
    if (this.isShadowMode(settings)) {
      this.log(ctx, `shadow mode — καμία ενέργεια για ${decision.kind}`);
      return {
        executed: false,
        wouldBe: decision,
        deskWritesEnabled: this.isDeskWritesEnabled(settings),
      };
    }

    switch (decision.kind) {
      case 'CREATE_TICKET':
        return this.createTicket(ctx, decision.classification, settings);
      case 'APPEND_TO_TICKET':
        return this.appendToTicket(ctx, decision.deskTicketId, settings);
      // Καμία ενέργεια προς τα έξω: το μόνο που χρειάζονται είναι η έκβασή
      // τους, και αυτή γίνεται στο finalize — **μετά** την εγγραφή του Mongo.
      case 'NEEDS_REVIEW':
      case 'SKIP':
        return Promise.resolve({
          executed: true,
          // Δεν πέρασαν από κανέναν guard του D29 — η τιμή διαβάζεται εδώ,
          // ώστε το πεδίο να λέει τι ίσχυε και σε αυτά τα μονοπάτια.
          deskWritesEnabled: this.isDeskWritesEnabled(settings),
        });
      default:
        return assertNever(decision);
    }
  }

  /**
   * Η **έκβαση** του μηνύματος — μετακίνηση, ετικέτα ή και τα δύο (D24) — ως
   * ξεχωριστό βήμα που καλεί το finalize stage αφού έχει γράψει το
   * `processed_messages`.
   *
   * Γιατί δεν γίνεται μέσα στο `execute()`, όπου θα ήταν φυσικότερη: η σειρά
   * «Mongo πρώτα, έκβαση μετά» είναι ρητή απαίτηση της αρχιτεκτονικής, και ο
   * λόγος φαίνεται στο σενάριο κατάρρευσης — email που έφυγε από το inbox με
   * τη Mongo να λέει ακόμη `CLAIMED` είναι αόρατο και στον άνθρωπο και στην
   * αναφορά. Το αντίστροφο (status γραμμένο, email στο inbox) δεν χάνει
   * τίποτα. Ο μόνος τρόπος να τηρηθεί η σειρά είναι η έκβαση να μην ανήκει
   * στο ίδιο βήμα με την εκτέλεση της απόφασης.
   *
   * Ο shadow guard επαναλαμβάνεται εδώ **επίτηδες**: αυτή η μέθοδος είναι
   * δεύτερη δημόσια είσοδος προς το Zoho Mail, και ο κανόνας «το act stage
   * είναι το μοναδικό σημείο ελέγχου του SHADOW_MODE» αφορά το stage, όχι μια
   * συγκεκριμένη γραμμή. Και οι δύο είσοδοι περνούν από το ίδιο
   * `isShadowMode()`. Η ετικέτα είναι εγγραφή προς τα έξω όσο και η
   * μετακίνηση, οπότε καλύπτεται από τον **ίδιο** guard, στην ίδια θέση.
   *
   * Οι ρυθμίσεις έρχονται από `ctx.settings`, ίδιο snapshot με το `execute()`
   * — καλούνται και οι δύο μέσα στο ίδιο job, άρα δεν υπάρχει περιθώριο να
   * δουν διαφορετική τιμή.
   */
  async disposeOf(
    ctx: PipelineContext,
    decision: Decision,
  ): Promise<DispositionResult> {
    const settings = ctx.settings;

    if (this.isShadowMode(settings)) {
      this.log(ctx, `shadow mode — καμία έκβαση για ${decision.kind}`);
      return { applied: [] };
    }

    switch (decision.kind) {
      case 'NEEDS_REVIEW':
        return this.dispose(ctx, this.planFor('review', settings));
      // Η **μόνη** απόφαση που μπορεί να κουβαλά κανόνα τακτοποίησης (D28).
      case 'SKIP':
        return this.dispose(
          ctx,
          this.skippedPlan(ctx, decision.skippedRuleKey, settings),
        );
      // Κάθε μήνυμα σημαίνεται — με φάκελο, ετικέτα ή και τα δύο. Το ότι
      // υπάρχει ήδη αντίγραφο στο Desk δεν είναι λόγος να μείνει ασήμαντο.
      case 'CREATE_TICKET':
      case 'APPEND_TO_TICKET':
        return this.dispose(ctx, this.planFor('ticketed', settings));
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
    // D20: όταν υπάρχουν ρυθμισμένα τμήματα (T37), εδώ γίνεται μόνο η
    // αναζήτηση στη λίστα με το key που επέλεξε το LLM (T38) — καμία κρίση.
    const departmentId = this.resolveDepartmentId(settings, classification);
    // D31: δίπλα στο τμήμα, για τον **ίδιο** λόγο που εκείνο τρέχει εδώ —
    // καθαρή αναζήτηση στο snapshot, καμία κρίση, κανένα δίκτυο.
    const priority = this.resolvePriority(settings, classification);

    // ── D29: εδώ και όχι μια γραμμή πιο πάνω ──
    // Η θέση του guard είναι απαίτηση, όχι προτίμηση. Οι δύο αναζητήσεις από
    // πάνω δεν αγγίζουν δίκτυο, οπότε το να τρέχουν κανονικά σημαίνει ότι η
    // δοκιμαστική λειτουργία επικυρώνει **πραγματικά** τις αντιστοιχίσεις:
    // ένα `DepartmentMismatchError` ή `PriorityMismatchError` εμφανίζεται στη
    // δοκιμή αντί να περιμένει την πρώτη μέρα σε production. Κάτω από αυτή τη
    // γραμμή αρχίζει το I/O — και τίποτα από αυτό δεν επιτρέπεται να συμβεί.
    if (!this.isDeskWritesEnabled(settings)) {
      return this.skippedDeskWrite(ctx, 'CREATE_TICKET');
    }

    // **Πριν** τη δημιουργία, γιατί το description πρέπει να πει τι δεν θα
    // μεταφερθεί — και το description γράφεται μία φορά, εδώ.
    const attachments = await this.prepareAttachments(ctx);
    const contactId = await this.resolveContactId(ctx.summary);

    const ticket = await this.desk.createTicket({
      // D20 — το `departmentId` προέκυψε πιο πάνω από lookup στη λίστα
      // ρυθμίσεων (ή, με κενή λίστα, από το προεπιλεγμένο τμήμα — D3).
      departmentId,
      contactId,
      subject: sanitizeSubject(classification.suggestedSubject),
      description: buildDescription(ctx, classification, attachments.notice),
      // D13 όταν η λίστα είναι κενή (το enum ταιριάζει ήδη με το picklist και
      // η τιμή πέρασε αυτούσια), D31 αλλιώς: εδώ φτάνει το `zohoPriority` της
      // γραμμής, ποτέ το `key` — είναι εσωτερικό slug.
      priority,
    });

    this.log(
      ctx,
      `δημιουργήθηκε ticket deskTicketId=${ticket.id} contactId=${contactId}`,
    );

    const tagWarnings = await this.associateTags(
      ctx,
      ticket.id,
      buildTags(ctx.summary, classification, attachments),
    );
    const attachmentWarnings = await this.uploadAttachments(
      ctx,
      ticket.id,
      attachments,
    );
    const threadWarnings = await this.rememberThread(ctx, ticket.id, contactId);
    const warnings = [...tagWarnings, ...attachmentWarnings, ...threadWarnings];

    return {
      executed: true,
      // Σταθερό `true` και όχι δεύτερη ανάγνωση της ρύθμισης: ο guard του D29
      // πέρασε πιο πάνω, και το ticket **υπάρχει**. Ό,τι κι αν λέει τώρα το
      // snapshot, αυτό που έγινε δεν αλλάζει.
      deskWritesEnabled: true,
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

  /**
   * D20 — μεταφράζει την επιλογή τμήματος του LLM (T38) σε Zoho department
   * id μέσω της λίστας ρυθμίσεων (T37). Καθαρή αναζήτηση, καμία κρίση.
   *
   * - **Κενή ή απούσα λίστα** → ό,τι ίσχυε πριν (D3): το προεπιλεγμένο
   *   τμήμα από τις ρυθμίσεις.
   * - **Μη κενή λίστα** → βρίσκει τη γραμμή με `key === classification.department`.
   *   Καμία αντιστοίχιση (λείπει το `department` ή δεν υπάρχει τέτοιο `key`)
   *   → {@link DepartmentMismatchError}, ποτέ σιωπηλό fallback στο
   *   προεπιλεγμένο (δες σχόλιο του σφάλματος).
   */
  private resolveDepartmentId(
    settings: ActStageSettings,
    classification: ClassificationResult,
  ): string {
    const departments = settings.zohoDeskDepartments;

    if (!Array.isArray(departments) || departments.length === 0) {
      return requireSetting(settings, 'zohoDeskDefaultDepartmentId');
    }

    const match = departments.find(
      (department) => department.key === classification.department,
    );

    if (match === undefined) {
      throw new DepartmentMismatchError(classification.department);
    }

    return match.zohoDepartmentId;
  }

  /**
   * D31 — μεταφράζει το `key` προτεραιότητας που επέλεξε το LLM (T77) στην
   * τιμή του picklist `priority` του Desk, μέσω της λίστας ρυθμίσεων (T75).
   * Ίδιο μοτίβο με το {@link resolveDepartmentId}: καθαρή αναζήτηση, καμία
   * κρίση.
   *
   * - **Κενή ή απούσα λίστα** → ό,τι ίσχυε πριν (D13): η τιμή που έκρινε το
   *   μοντέλο πάει **αυτούσια** στο Desk, γιατί το enum του schema είναι τότε
   *   ακριβώς το picklist. Καμία μετάφραση, κανένα lookup.
   * - **Μη κενή λίστα** → βρίσκει τη γραμμή με `key === classification.priority`
   *   και επιστρέφει το `zohoPriority` της. Το `key` δεν φεύγει ποτέ προς το
   *   Desk· είναι εσωτερικό slug.
   *
   * Καμία αντιστοίχιση → {@link PriorityMismatchError}, ποτέ σιωπηλή πτώση σε
   * προεπιλεγμένη προτεραιότητα (δες το σχόλιο του σφάλματος).
   */
  private resolvePriority(
    settings: ActStageSettings,
    classification: ClassificationResult,
  ): string {
    const priorities = settings.zohoDeskPriorities;

    if (!Array.isArray(priorities) || priorities.length === 0) {
      return classification.priority;
    }

    const match = priorities.find(
      (priority) => priority.key === classification.priority,
    );

    if (match === undefined) {
      throw new PriorityMismatchError(
        classification.priority,
        priorities.map((priority) => priority.key),
      );
    }

    return match.zohoPriority;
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
    settings: ActStageSettings,
  ): Promise<ActResult> {
    // D29 — πριν από κάθε I/O, χωρίς αντίστοιχο του `resolveDepartmentId` να
    // αξίζει να προηγηθεί: το ticket υπάρχει ήδη, δεν υπάρχει τίποτα να
    // επικυρωθεί εδώ.
    if (!this.isDeskWritesEnabled(settings)) {
      return this.skippedDeskWrite(ctx, 'APPEND_TO_TICKET');
    }

    const attachments = await this.prepareAttachments(ctx);

    await this.desk.addComment(
      deskTicketId,
      buildDescription(ctx, undefined, attachments.notice),
    );
    this.log(ctx, `προστέθηκε σχόλιο στο deskTicketId=${deskTicketId}`);

    const warnings = await this.uploadAttachments(
      ctx,
      deskTicketId,
      attachments,
    );

    return {
      executed: true,
      // Ίδιο σκεπτικό με το `createTicket`: ο guard πέρασε, το σχόλιο μπήκε.
      deskWritesEnabled: true,
      deskTicketId,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  // ── Συνημμένα ────────────────────────────────────────────────

  /**
   * Δεύτερη κλήση `getOriginalMessage`, **μέσα** στο act stage και μόνο στα
   * μονοπάτια που καταλήγουν σε ticket.
   *
   * Γιατί όχι επαναχρήση του RFC822 που κατεβάζει ήδη το `fetch-content`: εκεί
   * κρατιούνται μόνο τα parsed headers και το raw πετιέται — είναι ~1,8 MB για
   * τυπικό email με εικόνες, και το `PipelineContext` ζει σε όλη τη διάρκεια
   * του job, με μια κλήση προς LLM στη μέση. Έτσι, όσα μηνύματα καταλήγουν
   * `SKIP`/`NEEDS_REVIEW` (η πλειοψηφία) δεν πληρώνουν τίποτα. Τίμημα: μία
   * επιπλέον κλήση ανά ticket.
   *
   * Δεν ρωτάμε το `summary.hasAttachment` για να αποφασίσουμε αν αξίζει η
   * κλήση: επιβεβαιώθηκε ζωντανά ότι το Zoho δεν αναφέρει τις inline εικόνες
   * ως συνημμένα, οπότε ένα `false` εκεί δεν σημαίνει «κανένα αρχείο».
   *
   * **Ποτέ δεν πετάει.** Αποτυχία της κλήσης ή του parsing σημαίνει ticket
   * χωρίς συνημμένα και ρητή αναφορά μέσα στο ticket — χαμένο συνημμένο είναι
   * ανεκτό, χαμένο ticket όχι.
   */
  private async prepareAttachments(
    ctx: PipelineContext,
  ): Promise<PreparedAttachments> {
    try {
      const raw = await this.mail.getOriginalMessage(ctx.summary.messageId);
      const extraction = extractAttachments(raw);
      const policy = applyAttachmentPolicy(extraction);

      // Μόνο πλήθη, μεγέθη και **κωδικοί** λόγων — ποτέ όνομα αρχείου ή
      // περιεχόμενο (ARCHITECTURE.md).
      this.log(
        ctx,
        `συνημμένα: parts=${extraction.parts.length} ` +
          `accepted=${policy.accepted.length} rejected=${policy.rejected.length} ` +
          `bytes=${totalBytes(policy.accepted)}` +
          reasonSummary(policy.rejected),
      );

      return {
        accepted: policy.accepted,
        rejected: policy.rejected,
        fetchFailed: false,
        notice: buildAttachmentNotice({
          attaching: policy.accepted.length,
          rejected: policy.rejected,
          fetchFailed: false,
        }),
      };
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Τα συνημμένα δεν ανακτήθηκαν ` +
          `(${describe(error)}) — το ticket γράφεται χωρίς αρχεία και το ` +
          'αναφέρει ρητά.',
      );

      return {
        accepted: [],
        rejected: [],
        fetchFailed: true,
        notice: buildAttachmentNotice({
          attaching: 0,
          rejected: [],
          fetchFailed: true,
        }),
      };
    }
  }

  /**
   * Ανέβασμα **μετά** τη δημιουργία/ενημέρωση του ticket — που σημαίνει ότι
   * καμία αποτυχία εδώ δεν επιτρέπεται να την ακυρώσει. Ίδιο pattern με τα
   * {@link associateTags} / {@link rememberThread}: try/catch, log, warning.
   *
   * Ένα-ένα και σειριακά, όχι `Promise.all`: το Desk δέχεται ένα αρχείο ανά
   * κλήση, τα bytes είναι ήδη στη μνήμη, και η σειριακή ροή κρατά τον ρυθμό
   * ήπιο για τα 429 του `ZohoHttpClient`. Αποτυχία σε **ένα** αρχείο δεν
   * σταματά τα υπόλοιπα.
   *
   * Ό,τι τελικά δεν ανέβηκε γράφεται με **σχόλιο** στο ίδιο το ticket: το
   * description είχε ήδη γραφτεί λέγοντας ότι το αρχείο επισυνάπτεται, και
   * χωρίς αυτή τη διόρθωση το ticket θα ισχυριζόταν κάτι ψευδές. Το σχόλιο
   * είναι το μόνο διαθέσιμο κανάλι — το description δεν ξαναγράφεται.
   */
  private async uploadAttachments(
    ctx: PipelineContext,
    deskTicketId: string,
    attachments: PreparedAttachments,
  ): Promise<ActWarning[]> {
    if (attachments.fetchFailed) {
      return ['ATTACHMENT_FETCH_FAILED'];
    }

    if (attachments.accepted.length === 0) {
      return [];
    }

    const failed: string[] = [];

    for (const file of attachments.accepted) {
      try {
        await this.desk.uploadAttachment(deskTicketId, file);
      } catch (error) {
        failed.push(file.filename);
        this.logger.error(
          `[${ctx.zohoMessageId}] Το ανέβασμα συνημμένου απέτυχε ` +
            `(${describe(error)}, bytes=${file.bytes.length}, ` +
            `type=${file.contentType}) — το ticket ${deskTicketId} υπάρχει ήδη.`,
        );
      }
    }

    this.log(
      ctx,
      `συνημμένα: uploaded=${attachments.accepted.length - failed.length} ` +
        `failed=${failed.length}`,
    );

    if (failed.length === 0) {
      return [];
    }

    await this.reportUploadFailure(ctx, deskTicketId, failed);
    return ['ATTACHMENT_UPLOAD_FAILED'];
  }

  /**
   * Το σχόλιο-διόρθωση. Τα ονόματα είναι untrusted και το Desk αποδίδει το
   * `content` ως HTML, άρα περνούν από `textToHtml` όπως και το σώμα.
   * Αποτυχία **και** αυτού δεν ακυρώνει τίποτα: μένει το warning και το log.
   */
  private async reportUploadFailure(
    ctx: PipelineContext,
    deskTicketId: string,
    failed: readonly string[],
  ): Promise<void> {
    try {
      await this.desk.addComment(
        deskTicketId,
        textToHtml(buildUploadFailureNotice(failed)),
      );
    } catch (error) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Δεν γράφτηκε ούτε το σχόλιο για τα ` +
          `${failed.length} συνημμένα που δεν ανέβηκαν (${describe(error)}) — ` +
          'η πληροφορία μένει μόνο στα logs και στα warnings.',
      );
    }
  }

  // ── Έκβαση του email (καλείται και για τις τέσσερις αποφάσεις) ──

  /**
   * Η έκβαση ενός μηνύματος: μετακίνηση, ετικέτα ή και τα δύο, ανάλογα με το
   * disposition της (D24). Αυτή η μέθοδος δεν κάνει ποτέ **καμία** ενέργεια
   * στο Desk, ό,τι κι αν προηγήθηκε στο `execute()`.
   *
   * **Η ετικέτα πρώτα, και είναι σημαντικό:** αν μετακινήσουμε πρώτα και μετά
   * αποτύχει η ετικέτα, το μήνυμα έχει ήδη φύγει από τα μάτια του ανθρώπου με
   * ελλιπή σήμανση. Η αντίστροφη σειρά αφήνει, στη χειρότερη, ένα μήνυμα
   * σημασμένο στη θέση του — ορατό, δηλαδή η ασφαλής έκβαση· ίδιο σκεπτικό με
   * τη σειρά «Mongo πρώτα, φάκελος μετά» του finalize.
   *
   * **Καμία αποτυχία σκέλους δεν ακυρώνει το άλλο** — ίδιο μοτίβο με όλες τις
   * δευτερεύουσες ενέργειες του stage: try/catch, log, warning, συνέχισε.
   *
   * Δύο αστοχίες ανά σκέλος, με την ίδια σωστή έκβαση — το μήνυμα μένει εκεί
   * που είναι, δηλαδή ορατό σε άνθρωπο:
   *
   * - **Το id λείπει**: δεν στέλνουμε ποτέ κενό `destfolderId`/`labelId` στο
   *   Zoho — θα ήταν είτε σφάλμα είτε, χειρότερα, ενέργεια σε λάθος στόχο.
   *   Log `error`, καμία κλήση.
   * - **Η κλήση αποτυγχάνει**: το Mongo είναι η πηγή αλήθειας, όχι ο φάκελος
   *   (ARCHITECTURE.md). Log `warn` και συνεχίζουμε, ώστε το finalize να
   *   προλάβει να γράψει το status.
   *
   * Το `markAsRead` τρέχει, στην προεπιλεγμένη διαδρομή, **μόνο** όταν η
   * μετακίνηση όντως έγινε: υπήρχε ώστε ένα μήνυμα που **έφυγε** να μην
   * εμφανίζεται αδιάβαστο στον επόμενο φάκελο. Σε `label` το μήνυμα μένει στο
   * inbox και πρέπει να φαίνεται αδιάβαστο — αλλιώς χάνει ακριβώς την
   * ορατότητα για την οποία δεν μετακινήθηκε (D24). Αποτυχία του δεν ακυρώνει
   * τη μετακίνηση. Ένας **κανόνας** (D28) μπορεί να το ζητήσει ρητά και για
   * σκέτη ετικέτα — δες {@link MarkAsReadPolicy}.
   *
   * Η μέθοδος δεν διαβάζει ρυθμίσεις: παίρνει έτοιμο {@link DispositionPlan},
   * ώστε η ίδια λογική να εξυπηρετεί και τις δύο πηγές στόχων.
   */
  private async dispose(
    ctx: PipelineContext,
    plan: DispositionPlan,
  ): Promise<DispositionResult> {
    const applied: DispositionAction[] = [];
    const warnings: ActWarning[] = [...(plan.warnings ?? [])];
    let folderId: string | undefined;
    let labelId: string | undefined;
    /** Εφαρμόστηκε **κάθε** σκέλος που ζήτησε το disposition; (D28) */
    let complete = true;

    // ── Πρώτα η ετικέτα (δες σχόλιο μεθόδου για το γιατί η σειρά μετράει) ──
    if (dispositionUsesLabel(plan.disposition)) {
      const id = plan.labelId;

      if (id === null) {
        this.logger.error(
          `[${ctx.zohoMessageId}] Δεν υπάρχει ρυθμισμένη ετικέτα ${plan.name} — ` +
            'το μήνυμα μένει ασήμαντο, ορατό σε άνθρωπο.',
        );
        warnings.push('LABEL_NOT_CONFIGURED');
        complete = false;
      } else {
        try {
          await this.mail.applyLabel(ctx.summary.messageId, id);
          this.log(ctx, `μπήκε η ετικέτα ${plan.name} (${id})`);
          applied.push('label');
          labelId = id;
        } catch (error) {
          this.logger.warn(
            `[${ctx.zohoMessageId}] Η ετικέτα ${plan.name} δεν μπήκε ` +
              `(${describe(error)}) — το status δεν αλλάζει.`,
          );
          warnings.push('LABEL_FAILED');
          complete = false;
        }
      }
    }

    // ── Μετά η μετακίνηση, και το markAsRead μόνο αν αυτή πέτυχε ──
    if (dispositionUsesFolder(plan.disposition)) {
      const id = plan.folderId;

      if (id === null) {
        this.logger.error(
          `[${ctx.zohoMessageId}] Δεν υπάρχει ρυθμισμένος φάκελος ${plan.name} — ` +
            'το μήνυμα παραμένει στο inbox, ορατό σε άνθρωπο.',
        );
        warnings.push('FOLDER_NOT_CONFIGURED');
        complete = false;
      } else {
        try {
          await this.mail.moveToFolder(ctx.summary.messageId, id);
          this.log(ctx, `το μήνυμα μετακινήθηκε σε ${plan.name} (${id})`);
          applied.push('move');
          folderId = id;

          if (plan.markAsRead === 'after-move') {
            warnings.push(...(await this.markAsRead(ctx, plan.name)));
          }
        } catch (error) {
          this.logger.warn(
            `[${ctx.zohoMessageId}] Η μετακίνηση στον φάκελο ${plan.name} απέτυχε ` +
              `(${describe(error)}) — το status δεν αλλάζει.`,
          );
          warnings.push('MOVE_FAILED');
          complete = false;
        }
      }
    }

    // Ο κανόνας που ζήτησε ρητά σήμανση: μόνο με **όλα** τα σκέλη του
    // εκτελεσμένα — μήνυμα που έμεινε στο inbox μένει και αδιάβαστο (D28).
    if (plan.markAsRead === 'when-complete' && complete) {
      warnings.push(...(await this.markAsRead(ctx, plan.name)));
    }

    return {
      applied,
      ...(folderId !== undefined ? { folderId } : {}),
      ...(labelId !== undefined ? { labelId } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /**
   * Η σήμανση διαβασμένου. **Ποτέ** δεν αποφασίζει από μόνη της αν πρέπει να
   * τρέξει — αυτό το κρίνει ο καλών με βάση το {@link MarkAsReadPolicy} του
   * plan (D24 για την προεπιλογή, D28 για τους κανόνες).
   */
  private async markAsRead(
    ctx: PipelineContext,
    name: string,
  ): Promise<ActWarning[]> {
    try {
      await this.mail.markAsRead(ctx.summary.messageId);
      return [];
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Η σήμανση ως διαβασμένο απέτυχε ` +
          `(${describe(error)}) — η έκβαση ${name} εκτελέστηκε κανονικά.`,
      );
      return ['MARK_READ_FAILED'];
    }
  }

  /**
   * Οι στόχοι μιας έκβασης όπως τους λένε οι ρυθμίσεις (D24) — η διαδρομή που
   * ίσχυε πριν το D28 και ισχύει ακόμη για κάθε μήνυμα χωρίς κανόνα.
   */
  private planFor(
    outcome: DispositionOutcome,
    settings: ActStageSettings,
  ): DispositionPlan {
    return {
      name: outcome,
      disposition: this.dispositionFor(outcome, settings),
      folderId: this.targetId(outcome, 'folder', settings),
      labelId: this.targetId(outcome, 'label', settings),
      markAsRead: 'after-move',
    };
  }

  /**
   * Η έκβαση ενός SKIP: του **κανόνα** του όταν κουβαλά κλειδί που υπάρχει στο
   * ίδιο snapshot (D17), αλλιώς η προεπιλεγμένη των skipped.
   *
   * Κλειδί που δεν βρίσκεται δεν είναι λόγος εξαίρεσης ούτε `NEEDS_REVIEW`
   * (D28): το μήνυμα σωστά δεν έγινε ticket, και λάθος συρτάρι διορθώνεται με
   * ένα κλικ. Μένει warning + log, ώστε η αστοχία της ρύθμισης να φαίνεται.
   */
  private skippedPlan(
    ctx: PipelineContext,
    key: string | undefined,
    settings: ActStageSettings,
  ): DispositionPlan {
    const fallback = this.planFor('skipped', settings);

    if (typeof key !== 'string' || key.trim() === '') {
      return fallback;
    }

    const rule = this.findSkippedRule(settings, key);

    if (rule === undefined) {
      this.logger.error(
        `[${ctx.zohoMessageId}] Ο κανόνας τακτοποίησης "${key}" δεν υπάρχει ` +
          'στις ρυθμίσεις — ισχύει η προεπιλεγμένη έκβαση των skipped.',
      );
      return { ...fallback, warnings: ['SKIPPED_RULE_NOT_FOUND'] };
    }

    return {
      // Το `key` είναι slug ρύθμισης, ποτέ περιεχόμενο email — επιτρέπεται στα
      // logs, και είναι ακριβώς αυτό που ζητά η ιχνηλασιμότητα του D28.
      name: `skipped/${rule.key}`,
      disposition: ruleDisposition(rule),
      folderId: trimmedOrNull(rule.folderId),
      labelId: trimmedOrNull(rule.labelId),
      markAsRead: rule.markAsRead === true ? 'when-complete' : 'never',
    };
  }

  /**
   * Ο κανόνας με αυτό το `key`, ή `undefined`. Η ανάγνωση είναι αμυντική με
   * το ίδιο σκεπτικό που ισχύει σε όλο το stage: φθαρμένο snapshot δεν ρίχνει
   * την έκβαση, οδηγεί στην προεπιλογή.
   */
  private findSkippedRule(
    settings: ActStageSettings,
    key: string,
  ): SkippedRule | undefined {
    try {
      const rules = settings.zohoMailSkippedRules;
      return Array.isArray(rules)
        ? rules.find((rule) => rule?.key === key)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Τι ζητά η έκβαση, με **fail-safe στο `move`** — τη συμπεριφορά του D16.
   * Το `try/catch` καλύπτει το σενάριο «η ρύθμιση δεν διαβάζεται», ίδια
   * σύμβαση με το {@link targetId}: άγνωστη ρύθμιση δεν αφήνει ποτέ μήνυμα
   * χωρίς σήμανση.
   */
  private dispositionFor(
    outcome: DispositionOutcome,
    settings: ActStageSettings,
  ): Disposition {
    try {
      return dispositionOf(settings, outcome);
    } catch {
      this.logger.error(
        `Το disposition της έκβασης ${outcome} δεν διαβάζεται — ισχύει move.`,
      );
      return 'move';
    }
  }

  /**
   * Το id του προορισμού μιας έκβασης, φακέλου ή ετικέτας — `null` όταν
   * λείπει, είναι κενό ή η ανάγνωση πετάει. Ποτέ κλήση με κενό id.
   *
   * Ποια ρύθμιση αφορά ποια έκβαση το λέει το `DISPOSITION_TARGETS`, που το
   * μοιράζονται readiness, PUT και stage — καμία δεύτερη πηγή αλήθειας.
   */
  private targetId(
    outcome: DispositionOutcome,
    kind: 'folder' | 'label',
    settings: ActStageSettings,
  ): string | null {
    try {
      const value = (settings as Record<string, unknown>)[
        DISPOSITION_TARGETS[outcome][kind]
      ];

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

  /**
   * **Fail-safe προς την ενεργή λειτουργία** — ακριβώς αντίστροφα από το
   * {@link isShadowMode}, και επίτηδες: ρύθμιση που δεν διαβάζεται σημαίνει
   * «κανονική λειτουργία».
   *
   * Ο λόγος που η ασυμμετρία δεν είναι απροσεξία: το επικίνδυνο σενάριο —
   * εγγραφές προς τα έξω που δεν έπρεπε να γίνουν — το φράζει ήδη ο shadow
   * guard από πάνω, ο οποίος πέφτει σε shadow σε κάθε αμφιβολία. Ό,τι φτάνει
   * ως εδώ έχει ήδη άδεια να γράψει. Το ρίσκο που μένει είναι το αντίστροφο:
   * ένα σιωπηλά κλειστό Desk θα άφηνε αιτήματα πελατών χωρίς ticket επειδή
   * δεν διαβάστηκε μια ρύθμιση — απώλεια που κανείς δεν ζήτησε.
   */
  private isDeskWritesEnabled(settings: ActStageSettings): boolean {
    try {
      return settings.deskWritesEnabled !== false;
    } catch {
      this.logger.error(
        'Το deskWritesEnabled δεν διαβάζεται — οι εγγραφές προς το Desk ' +
          'μένουν ενεργές (ο shadow guard καλύπτει ήδη το αντίθετο ρίσκο).',
      );
      return true;
    }
  }

  /**
   * Η κοινή έκβαση των δύο μονοπατιών που θα έγραφαν στο Desk (D29).
   *
   * `executed: true` και όχι `false`: το `executed: false` σημαίνει
   * **αποκλειστικά** shadow mode σε ολόκληρο το codebase — το finalize γράφει
   * `shadowMode: !executed` — και δεν επιτρέπεται να αποκτήσει δεύτερη
   * σημασία. Ένα μήνυμα εδώ **δεν** είναι shadow: το Zoho Mail όντως θα
   * αλλάξει, ετικέτα και φάκελος τρέχουν κανονικά μετά το finalize.
   */
  private skippedDeskWrite(
    ctx: PipelineContext,
    kind: Decision['kind'],
  ): ActResult {
    this.log(
      ctx,
      `οι εγγραφές στο Desk είναι κλειστές — καμία ενέργεια για ${kind}, ` +
        'η έκβαση στο Mail συνεχίζει κανονικά',
    );

    return {
      executed: true,
      deskWritesEnabled: false,
      warnings: ['DESK_WRITES_DISABLED'],
    };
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
  attachments: PreparedAttachments,
): string[] {
  const tags: string[] = [classification.category];

  if (classification.containsCredentials) {
    tags.push(CREDENTIALS_TAG);
  }

  // Ό,τι βρήκαμε εμείς μετράει εξίσου με ό,τι δήλωσε το Zoho — δες
  // {@link ATTACHMENT_TAG} για το γιατί το δεύτερο δεν αρκεί.
  const foundFiles =
    attachments.accepted.length > 0 || attachments.rejected.length > 0;

  if (summary.hasAttachment === true || foundFiles) {
    tags.push(ATTACHMENT_TAG);
  }

  return tags;
}

/** Άθροισμα bytes — για τα logs, ποτέ για απόφαση. */
function totalBytes(files: readonly AcceptedAttachment[]): number {
  return files.reduce((sum, file) => sum + file.bytes.length, 0);
}

/** Οι λόγοι απόρριψης ως **κωδικοί**, χωρίς ονόματα αρχείων. */
function reasonSummary(rejected: readonly RejectedAttachment[]): string {
  if (rejected.length === 0) {
    return '';
  }

  const counts = new Map<string, number>();
  for (const item of rejected) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }

  const parts = [...counts].map(([reason, count]) => `${reason}=${count}`);
  return ` (${parts.join(' ')})`;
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
  attachmentNotice = '',
): string {
  return textToHtml(
    withNotice(bodyOrFallback(ctx, classification), attachmentNotice),
  );
}

function bodyOrFallback(
  ctx: PipelineContext,
  classification?: ClassificationResult,
): string {
  const body = ctx.bodyText;

  if (typeof body === 'string' && body.trim() !== '') {
    return body;
  }

  const summary =
    classification === undefined
      ? ''
      : sanitizeSummary(classification.summary).trim();

  return summary !== '' ? summary : DESCRIPTION_FALLBACK;
}

/**
 * Η ενότητα των συνημμένων μπαίνει στο **τέλος** του κειμένου, πριν το ενιαίο
 * `textToHtml`: τα ονόματα αρχείων είναι untrusted όσο και το σώμα, και ένα
 * `<script>` σε filename δεν επιτρέπεται να περάσει ως markup στο Desk.
 *
 * Κενό notice δεν αφήνει ίχνος — ένα email χωρίς αρχεία δεν αποκτά ενότητα
 * «Συνημμένα: κανένα».
 */
/**
 * **Τρία** newlines, όχι δύο: το Desk αποδίδει κάθε `<br />` με αισθητό κενό,
 * οπότε ένα διπλό newline δεν ξεχωρίζει από τα κενά ανάμεσα στις γραμμές του
 * πελάτη — η ενότητα διαβάζεται σαν να τη σύνταξε ο ίδιος. Επιβεβαιωμένο σε
 * ζωντανό ticket.
 */
function withNotice(text: string, notice: string): string {
  return notice === '' ? text : `${text}\n\n\n${notice}`;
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

/**
 * Το disposition ενός κανόνα, με **fail-safe στο `move`** — ίδιο συμβόλαιο με
 * το `dispositionOf()` των ρυθμίσεων. Το zod το επικυρώνει ήδη (D28), αλλά
 * κανόνας γραμμένος στο χέρι στη βάση δεν επιτρέπεται να αφήσει μήνυμα χωρίς
 * καμία σήμανση.
 */
function ruleDisposition(rule: SkippedRule): Disposition {
  const value: unknown = rule.disposition;
  return value === 'label' || value === 'both' ? value : 'move';
}

/** Κενό ή whitespace id μετρά ως **απόν**: ποτέ κλήση στο Zoho με κενό στόχο. */
function trimmedOrNull(value: string | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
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
