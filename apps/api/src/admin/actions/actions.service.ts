import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { CLASSIFICATION_CATEGORIES } from '@auto-tickets/shared';
import type {
  ApproveActionRequest,
  OperatorActionBlockedBody,
  OperatorActionBlockedReason,
  OperatorActionConflictBody,
  OperatorActionField,
  OperatorActionResponse,
  OperatorActionType,
  OperatorActionUpstreamErrorBody,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';

import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import {
  ApproveBlockedError,
  ApproveExecutor,
  ApproveUpstreamError,
} from './approve.executor';
import { DismissExecutor } from './dismiss.executor';
import { RerunExecutor } from './rerun.executor';

/**
 * Το status από το οποίο — και **μόνο** από το οποίο — ξεκινά κάθε ενέργεια
 * χειριστή (D33 v1). Ένα `TICKETED` έχει ήδη ticket (η ακύρωσή του είναι πράξη
 * στο Desk) και ένα `SKIPPED` ξαναγίνεται ορατό μέσα από το rerun αν ποτέ
 * χρειαστεί — αλλά αυτά είναι μελλοντικές αποφάσεις.
 */
const REQUIRED_STATUS: ProcessedMessageStatus = 'NEEDS_REVIEW';

/**
 * Το σώμα του approve (D33) — **όλα προαιρετικά**, γιατί το κανονικό αίτημα
 * είναι «ενέκρινε ό,τι έκρινε το μοντέλο». Ό,τι δίνεται είναι διόρθωση.
 *
 * `strict()`: άγνωστο κλειδί απορρίπτεται αντί να αγνοηθεί. Ένα αίτημα με
 * `priority` αντί για `priorityKey` που περνούσε σιωπηλά θα δημιουργούσε ticket
 * με **άλλη** προτεραιότητα από αυτή που είδε ο χειριστής στη φόρμα.
 *
 * Τα `departmentKey`/`priorityKey` δεν ελέγχονται εδώ ως προς τις λίστες
 * ρυθμίσεων: αυτό είναι σημασιολογικός έλεγχος και απαντά `422` με κωδικό που
 * το UI ξέρει να δείξει (D20/D31), όχι `400` «κακό σώμα».
 */
const approveRequestSchema = z
  .object({
    category: z.enum(CLASSIFICATION_CATEGORIES).optional(),
    departmentKey: z.string().trim().min(1).optional(),
    priorityKey: z.string().trim().min(1).optional(),
    subjectOverride: z.string().trim().min(1).optional(),
  })
  .strict();

/**
 * Το σώμα του αιτήματος, επικυρωμένο. **Απόν σώμα είναι έγκυρο** και σημαίνει
 * ακριβώς «καμία διόρθωση» — γι' αυτό το `undefined`/`null` γίνεται `{}` αντί
 * για σφάλμα.
 */
export function parseApproveRequest(body: unknown): ApproveActionRequest {
  const parsed = approveRequestSchema.safeParse(
    body === undefined || body === null ? {} : body,
  );

  if (!parsed.success) {
    throw new BadRequestException({
      statusCode: 400,
      message: 'Το σώμα του approve δεν είναι έγκυρο.',
      errors: parsed.error.issues.map((issue) => ({
        param: issue.path.join('.') || '(σώμα)',
        message: issue.message,
      })),
    });
  }

  return parsed.data;
}

/**
 * **Οι ενέργειες χειριστή** (D33) — μία είσοδος για τις τρεις, με τα κοινά
 * τους σε ένα σημείο: το snapshot ρυθμίσεων, οι guards λειτουργίας και η
 * μετάφραση της αρνημένης μετάβασης σε `409`.
 *
 * Δύο κανόνες που το ορίζουν:
 *
 * - **Ένα snapshot ανά ενέργεια** (D17). Διαβάζεται εδώ, στην κορυφή, και
 *   περνά στον executor. Ένα δεύτερο `snapshot()` πιο κάτω θα επέτρεπε στη
 *   ρύθμιση να αλλάξει ανάμεσα στον guard και στην εκτέλεση — ακριβώς η
 *   ασυνέπεια που η pipeline αποφεύγει με το ίδιο μέτρο.
 * - **Ο guard ζει εδώ, όχι στο UI και όχι μέσα στους Zoho clients** (D33).
 *   Ένα σημείο ελέγχου ανά ενέργεια, όπως ο shadow guard του act stage: δύο
 *   σημεία που γράφουν προς το Zoho με διαφορετική ερμηνεία του ίδιου
 *   διακόπτη είναι ακριβώς το είδος παγίδας που ο κανόνας υπάρχει να
 *   αποτρέπει.
 */
@Injectable()
export class ActionsService {
  private readonly logger = new Logger(ActionsService.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly messages: ProcessedMessageRepository,
    private readonly dismissExecutor: DismissExecutor,
    private readonly approveExecutor: ApproveExecutor,
    private readonly rerunExecutor: RerunExecutor,
  ) {}

  /**
   * **Dismiss** — το μήνυμα κλείνει ως `SKIPPED` και τακτοποιείται.
   *
   * Ελάχιστο σκαλί λειτουργίας: `shadowMode: false` (D33). Το
   * `deskWritesEnabled` **δεν** το αφορά — δεν γράφει τίποτα στο Desk· η
   * τακτοποίηση στο Mail είναι ακριβώς αυτό που επιτρέπει το δεύτερο σκαλί του
   * D29.
   */
  async dismiss(zohoMessageId: string): Promise<OperatorActionResponse> {
    const settings = await this.settings.snapshot();

    this.requireLiveMode(settings, 'DISMISS');

    const result = await this.dismissExecutor.execute(zohoMessageId, settings);

    if (result === null) {
      throw await this.transitionRefused(zohoMessageId, 'DISMISS');
    }

    return result;
  }

  /**
   * **Approve** — το `NEEDS_REVIEW` γίνεται ticket, με τα πεδία της κρίσης του
   * LLM ως αφετηρία και τις διορθώσεις του χειριστή ως υπερίσχυση.
   *
   * Ελάχιστο σκαλί λειτουργίας: `shadowMode: false` **και**
   * `deskWritesEnabled: true` (D33) — σε αντίθεση με το dismiss, εδώ γράφουμε
   * στο Desk. Οι δύο guards τρέχουν **πριν** από κάθε ανάγνωση audit ή Zoho:
   * μια ενέργεια που δεν επιτρέπεται δεν πληρώνει ούτε ένα query.
   *
   * Η σειρά των αποτυχιών είναι η σειρά των αιτίων: `400` για σώμα που δεν
   * διαβάζεται, `422` για σκαλί λειτουργίας ή ελλιπές/άκυρο αίτημα, `409`/`404`
   * όταν η μετάβαση δεν έγινε δεκτή, `502` όταν σταμάτησε το Zoho.
   */
  async approve(
    zohoMessageId: string,
    body: unknown,
  ): Promise<OperatorActionResponse> {
    const request = parseApproveRequest(body);
    const settings = await this.settings.snapshot();

    this.requireLiveMode(settings, 'APPROVE');
    this.requireDeskWrites(settings);

    const result = await this.runApprove(zohoMessageId, settings, request);

    if (result === null) {
      throw await this.transitionRefused(zohoMessageId, 'APPROVE');
    }

    return result;
  }

  /**
   * Ο executor δεν ξέρει από HTTP (συμβόλαιο του `actions.module.ts`): οι
   * domain αστοχίες του γίνονται **εδώ** απαντήσεις. Ένα σημείο μετάφρασης,
   * ώστε δύο ενέργειες να μη μπορούν να πουν το ίδιο πράγμα με άλλο status.
   */
  private async runApprove(
    zohoMessageId: string,
    settings: SettingsSnapshot,
    request: ApproveActionRequest,
  ): Promise<OperatorActionResponse | null> {
    try {
      return await this.approveExecutor.execute(
        zohoMessageId,
        settings,
        request,
      );
    } catch (error) {
      if (error instanceof ApproveBlockedError) {
        throw this.blocked(
          'APPROVE',
          error.reason,
          error.message,
          error.missing,
        );
      }

      if (error instanceof ApproveUpstreamError) {
        this.logger.warn(
          `[${zohoMessageId}] Η ενέργεια APPROVE σταμάτησε στο Zoho: ` +
            `${error.reason} — το μήνυμα επέστρεψε σε ${REQUIRED_STATUS}.`,
        );

        throw new BadGatewayException({
          statusCode: 502,
          message: error.message,
          reason: error.reason,
        } satisfies OperatorActionUpstreamErrorBody);
      }

      throw error;
    }
  }

  /**
   * **Rerun** — το μήνυμα ξαναμπαίνει στην ουρά για πλήρες πέρασμα από την
   * pipeline, με φρέσκια κρίση του μοντέλου.
   *
   * **Κανένα σκαλί λειτουργίας** (D29/D33) και **κανένα snapshot**: η ενέργεια
   * δεν γράφει τίποτα προς τα έξω το ίδιο και δεν διαβάζει καμία ρύθμιση — η
   * pipeline θα πάρει το δικό της snapshot όταν τρέξει (D17) και θα εφαρμόσει
   * ό,τι επιτρέπει το σκαλί **εκείνης** της στιγμής, όπως για κάθε μήνυμα.
   * Ένας guard εδώ θα απαγόρευε στον χειριστή να ξαναδοκιμάσει ακριβώς εκεί
   * που το χρειάζεται περισσότερο: σε shadow mode, όπου τίποτα δεν φεύγει
   * προς τα έξω ούτως ή άλλως.
   */
  async rerun(zohoMessageId: string): Promise<OperatorActionResponse> {
    const result = await this.rerunExecutor.execute(zohoMessageId);

    if (result === null) {
      throw await this.transitionRefused(zohoMessageId, 'RERUN');
    }

    return result;
  }

  /**
   * Ο guard του shadow mode. **Fail safe**, ακριβώς όπως στο act stage:
   * ρύθμιση που δεν διαβάζεται σημαίνει shadow mode, άρα η ενέργεια δεν
   * εκτελείται. Άγνωστη ρύθμιση δεν επιτρέπεται ποτέ να καταλήξει σε
   * πραγματική εγγραφή προς τα έξω — ούτε όταν την ζητά άνθρωπος.
   */
  private requireLiveMode(
    settings: SettingsSnapshot,
    action: OperatorActionType,
  ): void {
    if (isShadowMode(settings)) {
      throw this.blocked(
        action,
        'SHADOW_MODE',
        'Το shadow mode είναι ενεργό: τίποτα δεν φεύγει προς το Zoho, ούτε ' +
          'με ρητή εντολή χειριστή. Απενεργοποιήστε το «shadowMode» στις ' +
          'ρυθμίσεις και δοκιμάστε ξανά.',
      );
    }
  }

  /**
   * Ο guard των εγγραφών προς το Desk (D29). Ζει **μόνο** στο approve: το
   * dismiss δεν αγγίζει το Desk, και το rerun αφήνει την pipeline να κρίνει.
   *
   * **Fail-safe προς την ενεργή λειτουργία**, ακριβώς όπως στο act stage και
   * για τον ίδιο λόγο: το επικίνδυνο σενάριο το φράζει ήδη ο shadow guard από
   * πάνω, που πέφτει σε shadow σε κάθε αμφιβολία. Ό,τι φτάνει ως εδώ έχει ήδη
   * άδεια να γράψει· το ρίσκο που μένει είναι ένα σιωπηλά κλειστό Desk που
   * μπλοκάρει τον χειριστή χωρίς λόγο.
   */
  private requireDeskWrites(settings: SettingsSnapshot): void {
    let enabled: boolean;

    try {
      enabled = settings.deskWritesEnabled !== false;
    } catch {
      enabled = true;
    }

    if (!enabled) {
      throw this.blocked(
        'APPROVE',
        'DESK_WRITES_DISABLED',
        'Οι εγγραφές προς το Zoho Desk είναι κλειστές: κανένα ticket δεν ' +
          'δημιουργείται, ούτε με ρητή εντολή χειριστή. Ενεργοποιήστε το ' +
          '«deskWritesEnabled» στις ρυθμίσεις και δοκιμάστε ξανά.',
      );
    }
  }

  private blocked(
    action: OperatorActionType,
    reason: OperatorActionBlockedReason,
    message: string,
    missing?: readonly OperatorActionField[],
  ): UnprocessableEntityException {
    this.logger.warn(
      `Η ενέργεια ${action} δεν εκτελέστηκε: ${reason} — ο guard του API ` +
        'κρατά τα σκαλιά λειτουργίας και το συμβόλαιο του αιτήματος (D29/D33).',
    );

    return new UnprocessableEntityException({
      statusCode: 422,
      message,
      reason,
      ...(missing !== undefined ? { missing } : {}),
    } satisfies OperatorActionBlockedBody);
  }

  /**
   * Η μετάβαση δεν έγινε δεκτή. Δύο περιπτώσεις, δύο διαφορετικές απαντήσεις:
   *
   * - Το μήνυμα **υπάρχει** αλλά δεν είναι πια `NEEDS_REVIEW` → `409`, με το
   *   status που βρέθηκε. Διπλό κλικ, δεύτερη καρτέλα ή retry: η ενέργεια δεν
   *   εκτελείται δεύτερη φορά, και το UI λέει «η κατάσταση άλλαξε στο μεταξύ»
   *   αντί για σφάλμα σαν να φταίει ο χρήστης.
   * - Το μήνυμα **δεν υπάρχει** → `404`, όπως και το `GET` της λεπτομέρειας.
   *
   * Η ανάγνωση γίνεται **μόνο** σε αυτό το μονοπάτι: η ροή που πετυχαίνει δεν
   * πληρώνει τίποτα γι' αυτήν.
   */
  private async transitionRefused(
    zohoMessageId: string,
    action: OperatorActionType,
  ): Promise<ConflictException | NotFoundException> {
    const current = await this.messages.findByMessageId(zohoMessageId);

    if (current === null) {
      return new NotFoundException(
        `Δεν υπάρχει μήνυμα με zohoMessageId "${zohoMessageId}".`,
      );
    }

    this.logger.warn(
      `[${zohoMessageId}] Η ενέργεια ${action} δεν εκτελέστηκε: το μήνυμα ` +
        `είναι ${current.status}, όχι ${REQUIRED_STATUS}.`,
    );

    return new ConflictException({
      statusCode: 409,
      message:
        `Το μήνυμα δεν είναι σε ${REQUIRED_STATUS} αλλά σε ${current.status} — ` +
        'η κατάσταση άλλαξε στο μεταξύ και η ενέργεια δεν εκτελέστηκε.',
      currentStatus: current.status,
      requiredStatus: REQUIRED_STATUS,
    } satisfies OperatorActionConflictBody);
  }
}

/**
 * **Fail safe.** Αν το `shadowMode` δεν διαβάζεται ή δεν είναι boolean, η
 * απάντηση είναι «είμαστε σε shadow mode» — ίδια σύμβαση με το act stage,
 * ώστε οι δύο δρόμοι προς το Zoho να μη διαβάζουν αλλιώς τον ίδιο διακόπτη.
 */
function isShadowMode(settings: SettingsSnapshot): boolean {
  try {
    return settings.shadowMode !== false;
  } catch {
    return true;
  }
}
