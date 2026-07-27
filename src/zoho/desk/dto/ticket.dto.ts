import type { ClassificationPriority } from '../../../classification/llm/classification.schema';

/**
 * Payload για `POST /api/v1/tickets`.
 *
 * `priority` είναι ο ίδιος τύπος `'Normal' | 'Medium' | 'High'` του LLM
 * classifier (D13) — περνά **αυτούσιος**, καμία μετάφραση. Το reuse του
 * τύπου (αντί για ξεχωριστό literal union εδώ) εγγυάται ότι τα δύο άκρα
 * δεν μπορούν ποτέ να αποκλίνουν.
 *
 * **Δεν υπάρχει πεδίο `category`** (D4) — το Desk ticket δεν το έχει· η
 * δική μας κατηγορία (taxonomy) περνά ως ένα από τα `tags`, ποτέ ως πεδίο.
 */
export interface CreateTicketInput {
  readonly departmentId: string;
  readonly contactId: string;
  readonly subject: string;
  readonly description: string;
  readonly priority: ClassificationPriority;
  /** Ελεύθερα strings — καμία μορφοποίηση/κόψιμο εδώ (γίνεται στο T19/T21). */
  readonly tags: readonly string[];
}

/** Ό,τι επιστρέφει το Desk μετά τη δημιουργία ticket. */
export interface DeskTicket {
  readonly id: string;
  readonly ticketNumber?: string;
  readonly subject: string;
  readonly status?: string;
  readonly priority: ClassificationPriority;
  readonly departmentId: string;
  readonly contactId: string;
  readonly tags?: readonly string[];
}
