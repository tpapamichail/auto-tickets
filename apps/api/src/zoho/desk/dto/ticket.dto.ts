/**
 * Payload για `POST /api/v1/tickets`.
 *
 * `priority` είναι **`string`** (D31): το picklist `priority` του Desk δεν
 * είναι σταθερά του Zoho — κάθε οργανισμός το παραμετροποιεί. Με κενή
 * `zohoDeskPriorities` η τιμή εξακολουθεί να είναι μία από τις τρεις του D13
 * και περνά αυτούσια από το LLM· με ορισμένη λίστα είναι το `zohoPriority`
 * που επέλεξε το `act` stage. Ο παλιός στενός τύπος
 * (`ClassificationPriority`) θα ήταν πλέον ψέμα σε αυτό το άκρο, και το
 * αντίτιμο το γράφει ρητά το D31: «το `priority` παύει να είναι σταθερά που ο
 * compiler ελέγχει».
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
  readonly priority: string;
}

/** Ό,τι επιστρέφει το Desk μετά τη δημιουργία ticket. */
export interface DeskTicket {
  readonly id: string;
  readonly ticketNumber?: string;
  readonly subject: string;
  readonly status?: string;
  /** Ό,τι γύρισε το Desk — δικό του picklist, δικό του λεξιλόγιο (D31). */
  readonly priority: string;
  readonly departmentId: string;
  readonly contactId: string;
  readonly tags?: readonly string[];
}
