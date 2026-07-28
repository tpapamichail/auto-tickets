# T21 — Act stage + shadow guard

    Status: done
    Phase: 6
    depends_on: T06, T09, T10
    blocks: T22

## Στόχος

Εκτέλεση της απόφασης. **Το μοναδικό σημείο σε ολόκληρο το codebase που
ελέγχει το `SHADOW_MODE`.**

## Αρχεία

- `src/processing/stages/act.stage.ts`
- `src/processing/stages/act.stage.spec.ts`

## Τι να κάνεις

```ts
execute(ctx: PipelineContext, decision: Decision): Promise<ActResult>
```

### Shadow guard — ένα σημείο, στην κορυφή
```ts
if (config.shadowMode) {
  return { executed: false, wouldBe: decision };
}
```
Καμία εγγραφή προς Desk, καμία μετακίνηση email. Το `processed_messages`
γράφεται με `shadowMode: true` και το status **που θα έμπαινε** (γίνεται στο
finalize, T22).

> Απαγορεύεται `if (shadowMode)` οπουδήποτε αλλού — ούτε στους Zoho clients,
> ούτε στα υπόλοιπα stages. Αν χρειαστεί, το πλάνο είναι λάθος, όχι ο κανόνας.

### Ενέργειες

**`CREATE_TICKET`**
1. `findContactByEmail(fromAddress)` → αν `null`, `createContact()`.
2. `createTicket()` με:
   - `departmentId`: `ZOHO_DESK_DEFAULT_DEPARTMENT_ID` (D3)
   - `subject`: **sanitized** `suggestedSubject`
   - `description`: το **πλήρες** (μη redacted) κείμενο — πάει στο Desk
   - `priority`: από το classification, **αυτούσιο** — το enum ταιριάζει ήδη
     με το picklist του Desk (D13), κανένα mapping
   - `tags`: `[category]` (D4) + `contains-credentials` αν
     `containsCredentials === true` (D6 — **tag μόνο, το priority δεν αλλάζει**)
3. `threadTicketMapRepo.upsert({ zohoThreadId, deskTicketId, contactId })`.
4. `moveToFolder(messageId, ZOHO_MAIL_PROCESSED_FOLDER_ID)` (D16 — κάθε
   μήνυμα καταλήγει σε φάκελο, το inbox αδειάζει).

**`APPEND_TO_TICKET`** → `addComment(deskTicketId, body)`, μετά
`moveToFolder(messageId, ZOHO_MAIL_PROCESSED_FOLDER_ID)` (D16).

**`NEEDS_REVIEW`** → `moveToFolder(messageId, ZOHO_MAIL_REVIEW_FOLDER_ID)`.
**Καμία** ενέργεια στο Desk.

**`SKIP`** → `moveToFolder(messageId, ZOHO_MAIL_SKIPPED_FOLDER_ID)` (D16 —
πριν του D16 πήγαινε στο `Processed`, που τότε σήμαινε «δεν έγινε ticket»).

### Σειρά και ανθεκτικότητα
Το `thread_ticket_map` γράφεται **μετά** την επιτυχή δημιουργία ticket. Αν
αποτύχει η εγγραφή του map, το ticket υπάρχει ήδη — log `error` και επίστρεψε
επιτυχία με το ticketId. Η επόμενη απάντηση στο thread θα δημιουργήσει
δεύτερο ticket· ανεκτό false positive, όχι χαμένο αίτημα.

## Acceptance

- Test: `SHADOW_MODE=true` → **μηδέν** κλήσεις σε Desk client και **μηδέν**
  `moveToFolder`, για κάθε έναν από τους 4 τύπους απόφασης.
- Test: `CREATE_TICKET` με υπάρχον contact → **δεν** καλείται `createContact`.
- Test: `containsCredentials: true` → tag παρόν, **priority αμετάβλητο**.
- Test: `NEEDS_REVIEW` → move σε review folder, **καμία** κλήση Desk.
- Test: αποτυχία `upsert` του map → η κλήση επιστρέφει επιτυχία με ticketId.
- Test: το `subject` που φτάνει στο Desk έχει περάσει από sanitizer.

## Μην κάνεις

- Μη στείλεις απάντηση προς τον πελάτη (non-goal).
- Μην επεξεργαστείς attachments (non-goal).
- Μη διάσπαρτους ελέγχους shadow mode.
- Μη στείλεις `category` ως πεδίο ticket — μόνο ως tag.
