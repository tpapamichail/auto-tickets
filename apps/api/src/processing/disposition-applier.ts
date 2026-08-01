import {
  DISPOSITION_TARGETS,
  dispositionOf,
  dispositionUsesFolder,
  dispositionUsesLabel,
} from '../config/settings.types';
import type {
  Disposition,
  DispositionOutcome,
  SettingsSnapshot,
} from '../config/settings.types';

/**
 * **Η εφαρμογή της έκβασης ενός μηνύματος** (D24) — ετικέτα, μετακίνηση,
 * σήμανση διαβασμένου — ως καθαρή συνάρτηση, χωρίς Nest, χωρίς pipeline
 * context και χωρίς γνώση του **γιατί** εφαρμόζεται.
 *
 * Ζούσε μέσα στο `act.stage.ts` και βγήκε εδώ όταν απέκτησε δεύτερο καλούντα:
 * οι ενέργειες χειριστή (D33) εφαρμόζουν την **ίδια** έκβαση χωρίς να περνούν
 * από την pipeline. Δύο αντίγραφα θα σήμαιναν ότι η σειρά «ετικέτα πριν από
 * μετακίνηση» ή το «markAsRead μόνο μετά από επιτυχή μετακίνηση» μπορούν να
 * αποκλίνουν ανάμεσα στα δύο μονοπάτια — δηλαδή το ίδιο email να τακτοποιείται
 * αλλιώς ανάλογα με το ποιος το τακτοποίησε.
 */

/**
 * Οι αστοχίες που μπορεί να παραγάγει η έκβαση — **υποσύνολο** των
 * `ACT_WARNINGS` του act stage, το οποίο έχει και δικές του (Desk, συνημμένα,
 * κανόνες). Κωδικοί, ποτέ περιεχόμενο email.
 */
export const DISPOSITION_WARNINGS = [
  'FOLDER_NOT_CONFIGURED',
  'MOVE_FAILED',
  'LABEL_NOT_CONFIGURED',
  'LABEL_FAILED',
  'MARK_READ_FAILED',
] as const;

export type DispositionWarning = (typeof DISPOSITION_WARNINGS)[number];

/** Τα σκέλη που μπορεί να εκτελέσει μια έκβαση (D24). */
export type DispositionAction = 'move' | 'label';

/**
 * Πότε σημαίνεται το μήνυμα ως διαβασμένο. Τρεις πολιτικές, γιατί το D28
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
export type MarkAsReadPolicy = 'after-move' | 'when-complete' | 'never';

/**
 * Οι **στόχοι μιας έκβασης**, από όποια πηγή κι αν προέρχονται: τις
 * προεπιλεγμένες ρυθμίσεις ανά έκβαση (D24), έναν κανόνα τακτοποίησης (D28) ή
 * μια ενέργεια χειριστή (D33).
 *
 * Υπάρχει ώστε το {@link applyDisposition} να είναι **ένα** σώμα λογικής και
 * όχι τρία αντίγραφα.
 */
export interface DispositionPlan {
  /** Πώς λέγεται η έκβαση στα logs — έκβαση ή `skipped/<key>` του κανόνα. */
  readonly name: string;
  readonly disposition: Disposition;
  /** `null` = δεν έχει ρυθμιστεί· ποτέ δεν στέλνεται κενό id στο Zoho. */
  readonly folderId: string | null;
  readonly labelId: string | null;
  readonly markAsRead: MarkAsReadPolicy;
}

/**
 * Το αποτέλεσμα της **έκβασης**.
 *
 * Δεν λέγεται `moved` και δεν είναι boolean, επειδή η έκβαση **μπορεί να μη
 * μετακινήσει τίποτα** και να έχει κάνει τη δουλειά της σωστά (D24,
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
  readonly warnings?: readonly DispositionWarning[];
}

/**
 * Ό,τι χρειάζεται η έκβαση από το Zoho Mail — και **τίποτα άλλο**. Ο
 * `ZohoMailClient` το ικανοποιεί δομικά· η συνάρτηση δεν εξαρτάται από αυτόν,
 * ώστε να δοκιμάζεται χωρίς Nest και χωρίς δίκτυο.
 */
export interface MailDispositionClient {
  applyLabel(messageId: string, labelId: string): Promise<void>;
  moveToFolder(messageId: string, folderId: string): Promise<void>;
  markAsRead(messageId: string): Promise<void>;
}

/**
 * Το κανάλι καταγραφής. Ο καλών δίνει το **δικό του** πρόθεμα (το
 * `zohoMessageId`), ώστε οι γραμμές να μένουν ίδιες με πριν την εξαγωγή.
 */
export interface DispositionLog {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface ApplyDispositionInput {
  readonly mail: MailDispositionClient;
  /** Το id του μηνύματος **στο Zoho Mail**. */
  readonly messageId: string;
  readonly plan: DispositionPlan;
  readonly log: DispositionLog;
}

/**
 * Οι ρυθμίσεις που διαβάζει το {@link dispositionPlanFor} — μόνο οι εννιά των
 * τριών εκβάσεων, ώστε ο καλών να μη χρειάζεται πλήρες snapshot.
 */
export type DispositionSettings = Pick<
  SettingsSnapshot,
  | 'zohoMailReviewDisposition'
  | 'zohoMailReviewFolderId'
  | 'zohoMailReviewLabelId'
  | 'zohoMailTicketedDisposition'
  | 'zohoMailTicketedFolderId'
  | 'zohoMailTicketedLabelId'
  | 'zohoMailSkippedDisposition'
  | 'zohoMailSkippedFolderId'
  | 'zohoMailSkippedLabelId'
>;

/**
 * Η έκβαση ενός μηνύματος: μετακίνηση, ετικέτα ή και τα δύο, ανάλογα με το
 * disposition της (D24). **Καμία ενέργεια στο Desk**, ό,τι κι αν προηγήθηκε.
 *
 * **Η ετικέτα πρώτα, και είναι σημαντικό:** αν μετακινήσουμε πρώτα και μετά
 * αποτύχει η ετικέτα, το μήνυμα έχει ήδη φύγει από τα μάτια του ανθρώπου με
 * ελλιπή σήμανση. Η αντίστροφη σειρά αφήνει, στη χειρότερη, ένα μήνυμα
 * σημασμένο στη θέση του — ορατό, δηλαδή η ασφαλής έκβαση· ίδιο σκεπτικό με
 * τη σειρά «Mongo πρώτα, φάκελος μετά» του finalize.
 *
 * **Καμία αποτυχία σκέλους δεν ακυρώνει το άλλο** — try/catch, log, warning,
 * συνέχισε.
 *
 * Δύο αστοχίες ανά σκέλος, με την ίδια σωστή έκβαση — το μήνυμα μένει εκεί
 * που είναι, δηλαδή ορατό σε άνθρωπο:
 *
 * - **Το id λείπει**: δεν στέλνουμε ποτέ κενό `destfolderId`/`labelId` στο
 *   Zoho — θα ήταν είτε σφάλμα είτε, χειρότερα, ενέργεια σε λάθος στόχο.
 *   Log `error`, καμία κλήση.
 * - **Η κλήση αποτυγχάνει**: το Mongo είναι η πηγή αλήθειας, όχι ο φάκελος
 *   (ARCHITECTURE.md). Log `warn` και συνεχίζουμε.
 *
 * Το `markAsRead` τρέχει, στην προεπιλεγμένη διαδρομή, **μόνο** όταν η
 * μετακίνηση όντως έγινε: υπήρχε ώστε ένα μήνυμα που **έφυγε** να μην
 * εμφανίζεται αδιάβαστο στον επόμενο φάκελο. Σε `label` το μήνυμα μένει στο
 * inbox και πρέπει να φαίνεται αδιάβαστο — αλλιώς χάνει ακριβώς την ορατότητα
 * για την οποία δεν μετακινήθηκε (D24). Αποτυχία του δεν ακυρώνει τη
 * μετακίνηση. Ένας **κανόνας** (D28) μπορεί να το ζητήσει ρητά και για σκέτη
 * ετικέτα — δες {@link MarkAsReadPolicy}.
 *
 * Η συνάρτηση δεν διαβάζει ρυθμίσεις: παίρνει έτοιμο {@link DispositionPlan},
 * ώστε η ίδια λογική να εξυπηρετεί κάθε πηγή στόχων.
 */
export async function applyDisposition({
  mail,
  messageId,
  plan,
  log,
}: ApplyDispositionInput): Promise<DispositionResult> {
  const applied: DispositionAction[] = [];
  const warnings: DispositionWarning[] = [];
  let folderId: string | undefined;
  let labelId: string | undefined;
  /** Εφαρμόστηκε **κάθε** σκέλος που ζήτησε το disposition; (D28) */
  let complete = true;

  // ── Πρώτα η ετικέτα (δες σχόλιο για το γιατί η σειρά μετράει) ──
  if (dispositionUsesLabel(plan.disposition)) {
    const id = plan.labelId;

    if (id === null) {
      log.error(
        `Δεν υπάρχει ρυθμισμένη ετικέτα ${plan.name} — ` +
          'το μήνυμα μένει ασήμαντο, ορατό σε άνθρωπο.',
      );
      warnings.push('LABEL_NOT_CONFIGURED');
      complete = false;
    } else {
      try {
        await mail.applyLabel(messageId, id);
        log.info(`μπήκε η ετικέτα ${plan.name} (${id})`);
        applied.push('label');
        labelId = id;
      } catch (error) {
        log.warn(
          `Η ετικέτα ${plan.name} δεν μπήκε ` +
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
      log.error(
        `Δεν υπάρχει ρυθμισμένος φάκελος ${plan.name} — ` +
          'το μήνυμα παραμένει στο inbox, ορατό σε άνθρωπο.',
      );
      warnings.push('FOLDER_NOT_CONFIGURED');
      complete = false;
    } else {
      try {
        await mail.moveToFolder(messageId, id);
        log.info(`το μήνυμα μετακινήθηκε σε ${plan.name} (${id})`);
        applied.push('move');
        folderId = id;

        if (plan.markAsRead === 'after-move') {
          warnings.push(...(await markAsRead(mail, messageId, plan.name, log)));
        }
      } catch (error) {
        log.warn(
          `Η μετακίνηση στον φάκελο ${plan.name} απέτυχε ` +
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
    warnings.push(...(await markAsRead(mail, messageId, plan.name, log)));
  }

  return {
    applied,
    ...(folderId !== undefined ? { folderId } : {}),
    ...(labelId !== undefined ? { labelId } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Οι στόχοι μιας έκβασης όπως τους λένε οι ρυθμίσεις (D24) — η διαδρομή που
 * ισχύει για κάθε μήνυμα χωρίς κανόνα τακτοποίησης (D28).
 *
 * Το `onUnreadable` καλείται μόνο όταν το disposition δεν διαβάζεται καθόλου
 * (φθαρμένο snapshot): τότε ισχύει `move`, η συμπεριφορά του D16 — ένα μήνυμα
 * χωρίς σήμανση είναι μήνυμα που χάθηκε. Είναι callback και όχι
 * {@link DispositionLog} επειδή ο καλών αποφασίζει αν η γραμμή αφορά
 * συγκεκριμένο μήνυμα (η ρύθμιση δεν αφορά).
 */
export function dispositionPlanFor(
  outcome: DispositionOutcome,
  settings: DispositionSettings,
  onUnreadable?: (message: string) => void,
): DispositionPlan {
  return {
    name: outcome,
    disposition: readDisposition(outcome, settings, onUnreadable),
    folderId: targetId(outcome, 'folder', settings),
    labelId: targetId(outcome, 'label', settings),
    markAsRead: 'after-move',
  };
}

/**
 * Η σήμανση διαβασμένου. **Ποτέ** δεν αποφασίζει από μόνη της αν πρέπει να
 * τρέξει — αυτό το κρίνει ο καλών με βάση το {@link MarkAsReadPolicy}.
 */
async function markAsRead(
  mail: MailDispositionClient,
  messageId: string,
  name: string,
  log: DispositionLog,
): Promise<DispositionWarning[]> {
  try {
    await mail.markAsRead(messageId);
    return [];
  } catch (error) {
    log.warn(
      `Η σήμανση ως διαβασμένο απέτυχε ` +
        `(${describe(error)}) — η έκβαση ${name} εκτελέστηκε κανονικά.`,
    );
    return ['MARK_READ_FAILED'];
  }
}

/**
 * Τι ζητά η έκβαση, με **fail-safe στο `move`** — τη συμπεριφορά του D16.
 * Το `try/catch` καλύπτει το σενάριο «η ρύθμιση δεν διαβάζεται», ίδια
 * σύμβαση με το {@link targetId}: άγνωστη ρύθμιση δεν αφήνει ποτέ μήνυμα
 * χωρίς σήμανση.
 */
function readDisposition(
  outcome: DispositionOutcome,
  settings: DispositionSettings,
  onUnreadable?: (message: string) => void,
): Disposition {
  try {
    return dispositionOf(settings, outcome);
  } catch {
    onUnreadable?.(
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
 * μοιράζονται readiness, PUT και έκβαση — καμία δεύτερη πηγή αλήθειας.
 */
function targetId(
  outcome: DispositionOutcome,
  kind: 'folder' | 'label',
  settings: DispositionSettings,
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

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά δεδομένα του μηνύματος. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
