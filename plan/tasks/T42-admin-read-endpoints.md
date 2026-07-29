# T42 — Read-only endpoints: μηνύματα, λεπτομέρεια, στατιστικά

    Status: todo
    Phase: 10
    depends_on: T41
    blocks: T46, T47

## Στόχος

Το read-model του UI (D23): τρία read-only endpoints κάτω από τον
`BearerGuard`, πάνω στα `processed_messages` και `classification_audit`.
Καμία κλήση Zoho, καμία μετάλλαξη. TDD πλήρες — είναι νέα συμπεριφορά.

## Αρχεία

- `apps/api/src/admin/messages.controller.ts` (+ spec, νέα)
- `apps/api/src/admin/stats.service.ts` (+ spec, νέα)
- `apps/api/src/admin/admin.module.ts` (καταχώρηση)
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  (+ spec — νέες read μέθοδοι μόνο)
- `apps/api/src/persistence/repositories/classification-audit.repository.ts`
  (+ spec — `findByZohoMessageId` αν δεν υπάρχει)
- `apps/api/test/admin-messages.e2e-spec.ts` (νέο)
- `packages/shared/src/admin.ts` (οι τύποι query/response των τριών
  endpoints — εδώ, όχι τοπικά στο api)

## Τι να κάνεις

### `GET /admin/messages`

Query: `status?`, `decisionPath?`, `q?` (substring σε `subject` **ή**
`fromAddress`, case-insensitive, escaped — όχι raw regex από τον χρήστη),
`from?`/`to?` (ISO, φιλτράρουν `receivedTime`), `page=1`, `pageSize=25`
(max 100 — μεγαλύτερο → 422). Ταξινόμηση `receivedTime` φθίνουσα.

Response: `{ items, total, page, pageSize }`. Τα `items` είναι η wire
μορφή του `ProcessedMessage` **χωρίς** το πλήρες `decision` (μόνο
`category`, `department`, `confidence` αν υπάρχουν) — η λίστα είναι
ελαφριά, η λεπτομέρεια πλήρης.

### `GET /admin/messages/:zohoMessageId`

Το πλήρες document + `audits: ClassificationAudit[]` (όλες οι εγγραφές
του μηνύματος, νεότερη πρώτη). Ανύπαρκτο id → 404.

### `GET /admin/stats`

Query: `hours=24` (max 720). Response: `{ total, byStatus, byDecisionPath,
shadow }` — counts με aggregation στη Mongo (`$group`), όχι με fetch όλων
των documents. `shadow` = πόσα από αυτά έτρεξαν με `shadowMode: true`.

### Κανόνες

- Τα φίλτρα συνδυάζονται με AND· άγνωστες τιμές enum → 422 με ελληνικό
  μήνυμα, όχι σιωπηλή αγνόηση.
- Query validation με zod στο controller layer, στο μοτίβο των υπαρχόντων
  admin DTOs.
- Indexes: υπάρχουν ήδη `{status, updatedAt}` και `receivedTime` — αν η
  λίστα χρειάζεται κάτι ακόμη (π.χ. `{status, receivedTime}`), πρόσθεσέ
  το στο schema, όχι χειροκίνητα στη βάση.

## Acceptance

- Unit + e2e tests (mongodb-memory-server) για: pagination και όρια,
  κάθε φίλτρο μόνο του και σε συνδυασμό, escaping του `q`, 404, 422 σε
  άκυρα enums/pageSize, σωστά counts στο stats, κενή βάση → κενά αλλά
  έγκυρα responses.
- Όλα τα endpoints απαιτούν bearer — e2e test ότι χωρίς token → 401.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Καμία μέθοδος write/update — read-only (D23).
- Καμία κλήση σε Zoho clients — ούτε για «εμπλουτισμό».
- Μην επιστρέψεις ποτέ σώμα email — δεν υπάρχει καν στη Mongo· μην το
  προσθέσεις.
- Μην αγγίξεις τα υπάρχοντα endpoints (settings, discovery, shadow-report).
