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
 * δική μας κατηγορία (taxonomy) περνά ως tag, ποτέ ως πεδίο.
 *
 * **Δεν υπάρχει ούτε πεδίο `tags`.** Επιβεβαιώθηκε ζωντανά: το
 * `POST /api/v1/tickets` απαντά `422 UNPROCESSABLE_ENTITY` («An extra
 * parameter 'tags' is found») όταν το payload το περιέχει — παρά ό,τι λέει
 * η τεκμηρίωση. Τα tags μπαίνουν με δεύτερη κλήση, μετά τη δημιουργία, στο
 * `POST /api/v1/tickets/{ticketId}/associateTag` (δες
 * `ZohoDeskClient.associateTags`).
 */
export interface CreateTicketInput {
  readonly departmentId: string;
  readonly contactId: string;
  readonly subject: string;
  readonly description: string;
  readonly priority: ClassificationPriority;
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
