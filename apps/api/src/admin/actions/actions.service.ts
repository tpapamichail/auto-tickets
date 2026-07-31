import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  NotImplementedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type {
  OperatorActionBlockedBody,
  OperatorActionBlockedReason,
  OperatorActionConflictBody,
  OperatorActionResponse,
  OperatorActionType,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';

import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { DismissExecutor } from './dismiss.executor';

/**
 * Το status από το οποίο — και **μόνο** από το οποίο — ξεκινά κάθε ενέργεια
 * χειριστή (D33 v1). Ένα `TICKETED` έχει ήδη ticket (η ακύρωσή του είναι πράξη
 * στο Desk) και ένα `SKIPPED` ξαναγίνεται ορατό μέσα από το rerun αν ποτέ
 * χρειαστεί — αλλά αυτά είναι μελλοντικές αποφάσεις.
 */
const REQUIRED_STATUS: ProcessedMessageStatus = 'NEEDS_REVIEW';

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

  /** T82 — η υλοποίηση έρχεται με το approve. */
  approve(zohoMessageId: string): Promise<OperatorActionResponse> {
    return Promise.reject(
      new NotImplementedException(
        `Η ενέργεια approve δεν έχει υλοποιηθεί ακόμη (μήνυμα ${zohoMessageId}).`,
      ),
    );
  }

  /** T83 — η υλοποίηση έρχεται με το rerun. */
  rerun(zohoMessageId: string): Promise<OperatorActionResponse> {
    return Promise.reject(
      new NotImplementedException(
        `Η ενέργεια rerun δεν έχει υλοποιηθεί ακόμη (μήνυμα ${zohoMessageId}).`,
      ),
    );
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

  private blocked(
    action: OperatorActionType,
    reason: OperatorActionBlockedReason,
    message: string,
  ): UnprocessableEntityException {
    this.logger.warn(
      `Η ενέργεια ${action} δεν εκτελέστηκε: ${reason} — ο guard του API ` +
        'κρατά τα σκαλιά λειτουργίας (D29/D33).',
    );

    return new UnprocessableEntityException({
      statusCode: 422,
      message,
      reason,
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
