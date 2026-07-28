import { Injectable } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import { Decision, PipelineContext } from '../../processing/pipeline.types';
import { evaluateAutoSubmitted } from './auto-submitted.rule';
import { evaluateBlockedDomain } from './blocked-domain.rule';
import { evaluateDropSender } from './drop-sender.rule';
import { evaluateThreadMatch } from './thread-match.rule';

/**
 * Ό,τι μπορεί να αποφασίσει ο rule engine — **υποσύνολο** του `Decision` του
 * T15. Το `CREATE_TICKET` λείπει σκόπιμα: κατά την D5 ο rule engine είναι
 * καθαρά αρνητικός και **κανένα ticket δεν ανοίγει χωρίς κρίση LLM**. Επειδή
 * ο περιορισμός είναι στον τύπο και όχι σε σχόλιο, ένας μελλοντικός κανόνας
 * που θα επιχειρούσε `CREATE_TICKET` δεν κάνει compile.
 */
export type RuleOutcome = Extract<
  Decision,
  { kind: 'SKIP' | 'APPEND_TO_TICKET' }
>;

/**
 * Ντετερμινιστικοί κανόνες, με σειρά, **πρώτο match κερδίζει** (D5):
 *
 * | # | Συνθήκη | Απόφαση |
 * |---|---|---|
 * | 1 | `Auto-Submitted` ≠ `no` / `Precedence: bulk\|list\|junk` / `X-Autoreply`, `X-Autorespond`, `List-Id` | `SKIP AUTO_SUBMITTED` |
 * | 2 | Αποστολέας σε `DROP_SENDERS` | `SKIP DROP_SENDER` |
 * | 3 | Το thread υπάρχει στο `thread_ticket_map` | `APPEND_TO_TICKET` |
 * | 4 | Domain αποστολέα σε `BLOCKED_DOMAINS` (subdomain-aware) | `SKIP BLOCKED_DOMAIN` |
 * | 5 | — | `null` → LLM |
 *
 * Καμία κλήση προς Zoho ή LLM· ο μόνος I/O είναι η **ανάγνωση** του
 * `thread_ticket_map` στον κανόνα #3, και μόνο εφόσον οι #1/#2 δεν έκοψαν.
 *
 * Το `decisionPath` δεν το θέτει ο engine (δεν του ανήκει το context): το T22
 * το παράγει από το `kind` — `APPEND_TO_TICKET` → `THREAD_MATCH`, `SKIP` →
 * `RULE`.
 */
@Injectable()
export class RuleEngineService {
  constructor(
    private readonly config: AppConfigService,
    private readonly threadTicketMap: ThreadTicketMapRepository,
  ) {}

  /** `null` → κανένας κανόνας δεν αποφάσισε, πήγαινε στο LLM. */
  async evaluate(ctx: PipelineContext): Promise<RuleOutcome | null> {
    const fromAddress = ctx.summary.fromAddress;

    const autoSubmitted = evaluateAutoSubmitted(ctx.rawHeaders);
    if (autoSubmitted !== null) {
      return autoSubmitted;
    }

    const dropSender = evaluateDropSender(fromAddress, this.config.dropSenders);
    if (dropSender !== null) {
      return dropSender;
    }

    // Το `threadId` το γεμίζει το `fetch-content` stage από τα RFC 5322
    // headers — το Zoho δεν το δίνει. Κενό (stage που δεν έτρεξε) σημαίνει
    // «κανένα ταίριασμα», όχι σφάλμα: δες `evaluateThreadMatch`.
    const threadMatch = await evaluateThreadMatch(
      ctx.threadId ?? '',
      (threadId) => this.threadTicketMap.findByThreadId(threadId),
    );
    if (threadMatch !== null) {
      return threadMatch;
    }

    return evaluateBlockedDomain(fromAddress, this.config.blockedDomains);
  }
}
