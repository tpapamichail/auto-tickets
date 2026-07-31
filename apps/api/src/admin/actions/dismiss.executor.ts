import { Injectable, Logger } from '@nestjs/common';
import type {
  OperatorActionOutcome,
  OperatorActionResponse,
} from '@auto-tickets/shared';

import {
  applyDisposition,
  dispositionPlanFor,
} from '../../processing/disposition-applier';
import type {
  DispositionResult,
  DispositionSettings,
} from '../../processing/disposition-applier';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { toOperatorActions } from '../../persistence/repositories/processed-message.repository';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';

/**
 * Ό,τι διαβάζει το dismiss από τις ρυθμίσεις: **μόνο** τους στόχους των
 * εκβάσεων. Ο guard λειτουργίας (D29/D33) έχει ήδη κριθεί πιο πάνω, στο
 * `ActionsService` — εδώ δεν ξαναδιαβάζεται τίποτα.
 */
export type DismissSettings = DispositionSettings;

/**
 * **Dismiss** (D33): ο χειριστής κλείνει ένα `NEEDS_REVIEW` ως `SKIPPED` και
 * το μήνυμα τακτοποιείται όπως κάθε άλλο skipped.
 *
 * Η σειρά είναι του finalize αυτούσια, και για τον ίδιο λόγο:
 *
 * 1. **Πρώτα η Mongo** — μετάβαση status με conditional update, που είναι και
 *    το κλείδωμα της ενέργειας (δες `applyOperatorAction`). Δεύτερο κλικ
 *    βρίσκει το status αλλαγμένο και δεν εκτελεί τίποτα.
 * 2. **Μετά η έκβαση** στο Zoho Mail. Η αποτυχία της **δεν** αναιρεί το
 *    status: το email που έμεινε στο inbox με τη Mongo να λέει `SKIPPED` είναι
 *    ορατό σε άνθρωπο· το αντίστροφο (email τακτοποιημένο, Mongo χωρίς
 *    απόφαση) είναι σιωπηλή απώλεια. Ό,τι πήγε στραβά γράφεται στο ίχνος.
 *
 * **Γενική έκβαση, όχι κανόνας τακτοποίησης** (D28): οι κανόνες ταιριάζουν
 * σημασιολογικά με κρίση του μοντέλου, ενώ εδώ έχει ήδη αποφασίσει άνθρωπος.
 * Ένα σημασιολογικό ταίριασμα μετά την ανθρώπινη απόφαση θα ήταν δεύτερη
 * γνώμη σε ερώτημα που έκλεισε.
 */
@Injectable()
export class DismissExecutor {
  private readonly logger = new Logger(DismissExecutor.name);

  constructor(
    private readonly messages: ProcessedMessageRepository,
    private readonly mail: ZohoMailClient,
  ) {}

  /**
   * `null` σημαίνει «η μετάβαση δεν έγινε δεκτή» — το μήνυμα δεν υπάρχει ή δεν
   * είναι (πια) `NEEDS_REVIEW`. Ο καλών το μεταφράζει σε `409`/`404`: ο
   * executor δεν ξέρει από HTTP.
   */
  async execute(
    zohoMessageId: string,
    settings: DismissSettings,
  ): Promise<OperatorActionResponse | null> {
    const message = await this.messages.applyOperatorAction({
      zohoMessageId,
      from: 'NEEDS_REVIEW',
      to: 'SKIPPED',
      action: 'DISMISS',
      patch: {
        // D33 — η απόφαση είναι ανθρώπινη και πρέπει να ξεχωρίζει για πάντα από
        // ό,τι έκρινε το μοντέλο.
        decisionPath: 'OPERATOR',
        // Το μήνυμα δεν τακτοποιήθηκε με κανόνα (D28): ρητό `null`, ώστε να μη
        // μείνει κλειδί προηγούμενης απόπειρας να εξηγεί λάθος πράγμα.
        skippedRuleKey: null,
        lastError: null,
      },
    });

    if (message === null) {
      return null;
    }

    const trace = toOperatorActions(message.operatorActions);
    // Append-only ίχνος: η γραμμή που μόλις γράφτηκε είναι πάντα η τελευταία.
    const index = trace.length - 1;

    const disposition = await this.disposeOf(zohoMessageId, settings);
    const outcome = outcomeOf(disposition);
    const error = warningsOf(disposition);

    await (error === undefined
      ? this.messages.completeOperatorAction(zohoMessageId, index, outcome)
      : this.messages.completeOperatorAction(
          zohoMessageId,
          index,
          outcome,
          error,
        ));

    const action = {
      ...trace[index],
      outcome,
      ...(error !== undefined ? { error } : {}),
    };

    return {
      zohoMessageId: message.zohoMessageId,
      status: message.status,
      decisionPath: message.decisionPath,
      action,
      operatorActions: [...trace.slice(0, index), action],
    };
  }

  /**
   * Η έκβαση δεν επιτρέπεται να ακυρώσει την ενέργεια με κανέναν τρόπο — ούτε
   * με εξαίρεση. Ο `applyDisposition` την κάνει ήδη μη μοιραία· το `try/catch`
   * εδώ καλύπτει το ενδεχόμενο να αλλάξει αυτό κάποτε, ώστε η εγγυημένη
   * συμπεριφορά να μην εξαρτάται από άλλο αρχείο (ίδιο μοτίβο με το finalize).
   */
  private async disposeOf(
    zohoMessageId: string,
    settings: DismissSettings,
  ): Promise<DispositionResult> {
    try {
      return await applyDisposition({
        mail: this.mail,
        messageId: zohoMessageId,
        plan: dispositionPlanFor('skipped', settings, (message) =>
          this.logger.error(message),
        ),
        log: {
          info: (message) => this.logger.log(`[${zohoMessageId}] ${message}`),
          warn: (message) => this.logger.warn(`[${zohoMessageId}] ${message}`),
          error: (message) =>
            this.logger.error(`[${zohoMessageId}] ${message}`),
        },
      });
    } catch (error) {
      this.logger.warn(
        `[${zohoMessageId}] Η έκβαση του dismiss απέτυχε ` +
          `(${describe(error)}) — το status παραμένει SKIPPED.`,
      );
      return { applied: [], warnings: ['MOVE_FAILED'] };
    }
  }
}

/**
 * Πώς πήγε η ενέργεια συνολικά. Το `PARTIAL` υπάρχει επειδή σε `both` τα δύο
 * σκέλη αποτυγχάνουν ανεξάρτητα: ένα σκέτο `FAILED` θα έλεγε ψέματα για την
 * ετικέτα που όντως μπήκε.
 */
function outcomeOf(disposition: DispositionResult): OperatorActionOutcome {
  const warnings = disposition.warnings ?? [];

  if (warnings.length === 0) {
    return 'OK';
  }

  return disposition.applied.length > 0 ? 'PARTIAL' : 'FAILED';
}

/** Οι κωδικοί των αστοχιών, ενωμένοι — ποτέ μήνυμα εξαίρεσης. */
function warningsOf(disposition: DispositionResult): string | undefined {
  const warnings = disposition.warnings ?? [];
  return warnings.length > 0 ? warnings.join(',') : undefined;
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
