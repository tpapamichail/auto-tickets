import { Decision } from '../../processing/pipeline.types';

type AppendOutcome = Extract<Decision, { kind: 'APPEND_TO_TICKET' }>;

/** Ό,τι χρειάζεται ο κανόνας από το `thread_ticket_map` — τίποτα παραπάνω. */
export type ThreadTicketLookup = (
  threadId: string,
) => Promise<{ deskTicketId: string } | null>;

/**
 * Κανόνας #3 (D5) — το thread έχει ήδη ticket → σχόλιο στο υπάρχον, **χωρίς**
 * κλήση στο LLM. Ο μοναδικός I/O του rule engine (ανάγνωση `thread_ticket_map`).
 *
 * Προηγείται του κανόνα #4 σκόπιμα: η συνέχεια μιας συνομιλίας που ήδη έχει
 * ticket δεν χάνεται επειδή ο αποστολέας τυχαίνει να είναι σε blocked domain.
 */
export async function evaluateThreadMatch(
  threadId: string,
  lookup: ThreadTicketLookup,
): Promise<AppendOutcome | null> {
  if (threadId.trim().length === 0) {
    return null;
  }

  const mapping = await lookup(threadId);
  if (mapping === null || mapping.deskTicketId.length === 0) {
    return null;
  }

  return { kind: 'APPEND_TO_TICKET', deskTicketId: mapping.deskTicketId };
}
