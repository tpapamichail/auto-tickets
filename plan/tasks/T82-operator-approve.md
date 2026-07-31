# T82 — Approve: το NEEDS_REVIEW γίνεται ticket με ένα κλικ

    Status: done
    Phase: 16
    depends_on: T81
    blocks: T84, T85

## Στόχος

`POST /admin/messages/:zohoMessageId/actions/approve` — δημιουργεί το ticket
που το σύστημα δεν τόλμησε να δημιουργήσει μόνο του, με τα πεδία της κρίσης
του LLM ως αφετηρία και τις διορθώσεις του χειριστή ως υπερίσχυση.

## Το πρόβλημα που λύνει

Διάβασε **D33** (ενότητες «approve», «η δεύτερη εξαίρεση του D23», «το
ίχνος»). Το κρίσιμο: το σώμα του email **δεν αποθηκεύεται πουθενά**, άρα το
approve κάνει μία ζωντανή ανάγνωση από το Zoho Mail τη στιγμή της ενέργειας.
Στόχος ισοδυναμίας: ticket απαράλλακτο από αυτό που θα παρήγαγε το act stage.

## Αρχεία

- `apps/api/src/admin/actions/approve.executor.ts` (νέο, + spec)
- `apps/api/src/admin/actions/actions.module.ts` (**μόνο** η γραμμή provider
  του executor)
- `apps/api/src/admin/actions/actions.service.ts` (αντικατάσταση του `501`
  με κλήση του executor — το route υπάρχει ήδη από το T81)
- `apps/api/src/processing/stages/act.stage.ts` **μόνο** αν χρειάζεται export
  των `resolveDepartmentId`/`resolvePriority` — καμία αλλαγή συμπεριφοράς
- `apps/api/test/admin-actions.e2e-spec.ts` (επέκταση)

**Μην αγγίξεις** `llm.stage.ts`, `queue/`, `apps/web/`, τους Zoho clients.

> Το T83 τρέχει παράλληλα μόνο σε ξεχωριστό worktree — μοιράζεστε τα
> `actions.module.ts` / `actions.service.ts`. Στο ίδιο working tree: σειριακά.

## Τι να κάνεις

### 1. Το αίτημα

Body: `{ category?, departmentKey?, priorityKey?, subjectOverride? }` — όλα
προαιρετικά· ό,τι λείπει έρχεται από την **τελευταία** εγγραφή του
`classification_audit` του μηνύματος. Αν δεν υπάρχει καμία κρίση LLM (π.χ.
`CONTENT_BLOCKED_SENSITIVE`, breaker ανοιχτός), τα `category` και — εφόσον οι
αντίστοιχες λίστες είναι μη κενές — `departmentKey`/`priorityKey` γίνονται
**υποχρεωτικά**: `422` αν λείπουν, με αιτία που λέει στο UI τι να ζητήσει.

### 2. Guards, με τη σειρά

1. Snapshot ρυθμίσεων μία φορά (D17).
2. `shadowMode: true` **ή** `deskWritesEnabled: false` → `422` με ρητή αιτία
   (D33 — καμία ενέργεια δεν παρακάμπτει τα σκαλιά του D29).
3. Μετάφραση key → Zoho τιμή με τους resolvers του act stage
   (`resolveDepartmentId`, `resolvePriority`): key εκτός λίστας → `422` τώρα,
   όχι `NEEDS_REVIEW` ξανά — ο χειριστής είναι μπροστά, το λάθος διορθώνεται
   επί τόπου.
4. Conditional μετάβαση του T81. `409` αν το status δεν είναι `NEEDS_REVIEW`.

### 3. Η εκτέλεση, με τη σειρά του act/finalize (D33)

1. Ζωντανή ανάγνωση από το Mail: content (+ headers αν χρειάζεται) με τα
   **υπάρχοντα** methods του `ZohoMailClient`, normalization με τα υπάρχοντα
   `common/text` utils — ίδιο κείμενο με αυτό που θα έβλεπε το act. Μήνυμα
   που δεν υπάρχει πια στο Mail → `502` με αιτία, **rollback** της μετάβασης
   status (το μήνυμα ξαναγίνεται `NEEDS_REVIEW`, το ίχνος κρατά την αποτυχία).
2. Desk: contact find/create → `createTicket` (tags: category και
   `contains-credentials` όπως στο act — D4, D6) → εγγραφή στο
   `thread_ticket_map` με το αποθηκευμένο `zohoThreadId`, ώστε οι συνέχειες
   της συζήτησης να κάνουν πλέον `APPEND_TO_TICKET`.
3. Συνημμένα με το ίδιο `attachment-policy.ts` που χρησιμοποιεί το pipeline.
4. Mongo: status `TICKETED`, `ticketId`, `decisionPath: 'OPERATOR'`, ίχνος με
   τα τελικά `params` (ό,τι πραγματικά ίσχυσε, όχι μόνο ό,τι στάλθηκε).
5. Τελευταία η έκβαση των TICKETED μέσω του helper του T81 — αποτυχία της δεν
   αναιρεί τίποτα, γράφεται στο ίχνος (συμβόλαιο finalize).

Αποτυχία στο βήμα 2 **μετά** το `createTicket` (π.χ. στο thread_ticket_map):
το ticket υπάρχει — το status γίνεται `TICKETED` κανονικά και το σφάλμα
γράφεται στο ίχνος. Ποτέ μήνυμα `NEEDS_REVIEW` με ζωντανό ticket στο Desk.

## Acceptance

- Test: approve χωρίς body παίρνει τα πεδία από το τελευταίο audit και
  δημιουργεί ticket με ίδια tags/πεδία με αυτά που θα έγραφε το act stage.
- Test: overrides του χειριστή υπερισχύουν των τιμών του audit και γράφονται
  στο ίχνος.
- Test: μήνυμα χωρίς κρίση LLM και χωρίς πλήρες body → `422` με αιτία.
- Test: `shadowMode` ή `deskWritesEnabled: false` → `422`, καμία κλήση Desk.
- Test: άγνωστο `departmentKey`/`priorityKey` → `422`, καμία κλήση Desk.
- Test: δεύτερο approve → `409`, καμία δεύτερη κλήση Desk (idempotency).
- Test: αποτυχία ανάγνωσης Mail → `502`, το μήνυμα ξανά `NEEDS_REVIEW`.
- Test: αποτυχία έκβασης μετά από επιτυχές ticket → status `TICKETED`.
- Όλα με mocked Zoho clients (καμία δικτυακή κλήση)· e2e για τη ροή άκρη σε
  άκρη.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην αποθηκεύσεις το σώμα του email πουθενά — διαβάζεται, χρησιμοποιείται,
  πετιέται (D23/D30). Ούτε στο ίχνος, ούτε σε log.
- Μην καλέσεις το LLM — το approve είναι ανθρώπινη απόφαση, όχι νέα κρίση.
- Μην προσθέσεις νέα methods στους Zoho clients αν τα υπάρχοντα αρκούν· αν
  κάτι λείπει, χαζό HTTP wrapper μόνο, καμία business logic (αρχή σχεδίασης).
- Μην βάλεις fallback σε default department/priority — ασυμφωνία σημαίνει
  `422`, ποτέ μαντεψιά (D20/D31).
- Μην αγγίξεις τη συμπεριφορά του pipeline — το approve ζει εξ ολοκλήρου στο
  `admin/actions/`.
