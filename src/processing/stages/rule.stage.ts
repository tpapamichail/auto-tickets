import { Injectable, Logger } from '@nestjs/common';

import { RuleEngineService } from '../../classification/rules/rule-engine.service';
import { PipelineContext } from '../pipeline.types';
import { DecisionOutcome, decideFromRule } from './decide.stage';

/**
 * Ο ντετερμινιστικός φραγμός πριν το LLM.
 *
 * `null` σημαίνει «κανένας κανόνας δεν αποφάσισε» και είναι η **μόνη** άδεια
 * για να κληθεί το μοντέλο — η παράκαμψη του LLM δεν είναι βελτιστοποίηση,
 * είναι ο κανόνας D5: ό,τι κόβεται ντετερμινιστικά δεν πληρώνεται σε tokens
 * και δεν εξαρτάται από τη διαθεσιμότητα του OpenRouter.
 *
 * Το stage δεν πιάνει εξαιρέσεις: αποτυχία ανάγνωσης του `thread_ticket_map`
 * σημαίνει ότι **δεν ξέρουμε** αν το thread έχει ήδη ticket· να συνεχίσουμε
 * στο LLM θα άνοιγε δεύτερο ticket στο ίδιο νήμα. Το σφάλμα ανεβαίνει, το
 * BullMQ ξαναπροσπαθεί.
 */
@Injectable()
export class RuleStage {
  private readonly logger = new Logger(RuleStage.name);

  constructor(private readonly engine: RuleEngineService) {}

  /**
   * Οι ρυθμίσεις (`blockedDomains`/`dropSenders`) διαβάζονται **μόνο** από
   * `ctx.settings` και περνούν στον engine ως παράμετρος — ο engine μένει
   * pure, όπως τον ορίζει το `ARCHITECTURE.md` (D17, T30).
   */
  async execute(ctx: PipelineContext): Promise<DecisionOutcome | null> {
    const outcome = await this.engine.evaluate(ctx, ctx.settings);

    if (outcome === null) {
      this.logger.log(
        `[${ctx.zohoMessageId}] rules: κανένας κανόνας δεν αποφάσισε — σειρά του LLM`,
      );
      return null;
    }

    const decided = decideFromRule(outcome);

    // Ο λόγος είναι κωδικός από closed enum, όχι ελεύθερο κείμενο — ασφαλές
    // για log και μετρήσιμο.
    this.logger.log(
      `[${ctx.zohoMessageId}] rules → ${outcome.kind} ` +
        `(${'reason' in outcome ? outcome.reason : outcome.deskTicketId}) ` +
        `path=${decided.decisionPath}`,
    );

    return decided;
  }
}
