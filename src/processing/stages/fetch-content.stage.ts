import { Injectable, Logger } from '@nestjs/common';

import { parseHeaderBlock } from '../../classification/rules/auto-submitted.rule';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import { PipelineContext } from '../pipeline.types';
import { threadKeyFromHeaders } from '../thread-key';

/**
 * Πρώτο stage: φέρνει από το Zoho Mail ό,τι δεν χωρά στο job (που κουβαλά
 * **μόνο** το id).
 *
 * Δύο κλήσεις με **διαφορετική** βαρύτητα, και η διαφορά είναι η ουσία του
 * stage:
 *
 * 1. `getContent` — χωρίς σώμα δεν υπάρχει τίποτα να ταξινομηθεί. Η αποτυχία
 *    ανεβαίνει αυτούσια: το BullMQ θα ξαναπροσπαθήσει, και ο worker θα
 *    γράψει `NEEDS_REVIEW` ώστε να μη χαθεί το μήνυμα.
 * 2. `getOriginalMessage` — δίνει τα RFC822 headers που απαιτεί ο κανόνας #1
 *    (D7). Η αποτυχία **δεν** είναι μοιραία: τα `rawHeaders` μένουν
 *    `undefined`, ο κανόνας παρακάμπτεται (δες `evaluateAutoSubmitted`) και το
 *    μήνυμα συνεχίζει προς το LLM. Ένα auto-reply που περνά στο LLM είναι
 *    φθηνό λάθος· ένα χαμένο αίτημα δεν είναι.
 *
 * Το parsing των headers γίνεται **εδώ** και όχι στον rule engine: μία κλήση
 * ανά μήνυμα, ένα σημείο που ξέρει τη μορφή του RFC822, και ο engine μένει
 * pure πάνω στο `PipelineContext`.
 */
@Injectable()
export class FetchContentStage {
  private readonly logger = new Logger(FetchContentStage.name);

  constructor(private readonly mail: ZohoMailClient) {}

  async execute(ctx: PipelineContext): Promise<string> {
    const messageId = ctx.summary.messageId;
    const content = await this.mail.getContent(messageId, ctx.summary.folderId);

    await this.fillHeaders(ctx, messageId);

    // Το threadId μπαίνει **πάντα**, ακόμη κι όταν τα headers λείπουν: ο rule
    // engine το διαβάζει αμέσως μετά και κενό κλειδί δεν επιτρέπεται.
    ctx.threadId = threadKeyFromHeaders(ctx.rawHeaders, messageId);

    this.logger.log(
      `[${ctx.zohoMessageId}] fetchContent: bytes=${content.length} ` +
        `headers=${ctx.rawHeaders === undefined ? 'no' : 'yes'}`,
    );

    return content;
  }

  /** Best-effort: ό,τι κι αν πάει στραβά, τα `rawHeaders` μένουν `undefined`. */
  private async fillHeaders(
    ctx: PipelineContext,
    messageId: string,
  ): Promise<void> {
    try {
      const raw = await this.mail.getOriginalMessage(messageId);
      ctx.rawHeaders = parseHeaderBlock(raw);
    } catch (error) {
      this.logger.warn(
        `[${ctx.zohoMessageId}] Το originalmessage δεν ανακτήθηκε ` +
          `(${describe(error)}) — ο κανόνας auto-submitted παρακάμπτεται και ` +
          'το μήνυμα συνεχίζει προς το LLM.',
      );
    }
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
