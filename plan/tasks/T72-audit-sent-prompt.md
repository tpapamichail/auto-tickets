# T72 — Το audit κρατά αυτούσιο ό,τι έφυγε στο LLM

    Status: done
    Phase: 15
    depends_on: —
    blocks: T73, T74

## Στόχος

Σήμερα το `classification_audit` κρατά μόνο το `redactedInput` — το λογοκριμένο
**σώμα**. Στο μοντέλο όμως φεύγει ολόκληρο το user message: αποστολέας
(αυτούσιος, D25/κενό 2), λογοκριμένο θέμα, λογοκριμένο σώμα, μέσα σε
οριοθέτες με nonce. Ο χειριστής που θέλει να επαληθεύσει ότι το redaction
αφαίρεσε τα ευαίσθητα βλέπει σήμερα τα δύο τρίτα του payload: **ό,τι περάσει
μέσα από το θέμα είναι αόρατο**.

Το audit αποκτά πεδίο `sentPrompt` με το user message **αυτούσιο, όπως
στάλθηκε**. Αυτό είναι το task του api + `packages/shared`· το UI είναι το T73
και η τεκμηρίωση το T74.

## Αρχεία

- `packages/shared/src/admin.ts` — `ClassificationAuditView`
- `apps/api/src/persistence/schemas/classification-audit.schema.ts`
- `apps/api/src/persistence/repositories/classification-audit.repository.ts` — `AuditRecord`
- `apps/api/src/classification/llm/classifier.service.ts`
- `apps/api/src/admin/messages.controller.ts` — `toAuditView`
- τα αντίστοιχα `*.spec.ts` + `apps/api/test/admin-messages.e2e-spec.ts`

**Μην αγγίξεις** το `apps/web` (T73) ούτε αρχεία `.md` (T74).

## Τι να κάνεις

### 1. Το πεδίο

Ονομασία: `sentPrompt`. Σημασία, γραμμένη ως σχόλιο στα τρία σημεία που
ορίζεται:

> Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο — αποστολέας,
> λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
> ποτέ κλήση.

Το **system μέρος δεν αποθηκεύεται**: χτίζεται αποκλειστικά από ρυθμίσεις,
καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί (δες το σχόλιο του
`buildSystemPrompt`), και ταυτοποιείται ήδη από τα `promptVersion` +
`settingsVersion` της ίδιας εγγραφής. Γράψ' το ως σχόλιο ώστε να μη μοιάζει
παράλειψη.

Στο Mongo schema το πεδίο έχει `default: ''` — οι παλιές εγγραφές δεν το έχουν
και **δεν γίνεται migration**. Η ανάγνωση είναι αμυντική παντού.

Το `redactedInput` **μένει** και συνεχίζει να γράφεται: είναι το πεδίο που
αναφέρει ρητά το threat model του D25 και το διαβάζουν υπάρχοντα tests. Το
τίμημα (το σώμα αποθηκεύεται δύο φορές) είναι συνειδητό — δεν το «βελτιστοποιείς».

### 2. `classifier.service.ts`

Το `CallOutcome` αποκτά `sentPrompt: string`, με `''` στο `NO_CALL`.

Το `prompt.user` που φτάνει στο audit είναι **ακριβώς το αντικείμενο που
δόθηκε στο `client.complete`** — ποτέ δεύτερο χτίσιμο του prompt. Δεύτερη
κλήση στο `buildClassificationPrompt` θα παρήγαγε άλλον nonce και το audit θα
έδειχνε κείμενο που δεν στάλθηκε ποτέ.

Μονοπάτια, ρητά:

- **Επιτυχία** και **schema-miss**: `sentPrompt` = το user message.
- **Αποτυχία κλήσης** (timeout, HTTP σφάλμα): `sentPrompt` = το user message.
  Το κείμενο **έφυγε** στον τρίτο πάροχο ακόμη κι αν δεν ήρθε ποτέ απάντηση —
  αυτό ακριβώς θέλει να ελέγξει ο χειριστής.
- **Breaker ανοιχτός**: `''`. Τίποτα δεν χτίστηκε και τίποτα δεν έφυγε· κενό
  πεδίο, στο ύφος των ήδη κενών `model` / `rawResponse`.
- Τα μονοπάτια που γυρίζουν πριν από το audit (`redactionBlock`, κείμενο που
  λείπει ή είναι κενό, θέμα που λείπει) μένουν **ακριβώς όπως είναι**: δεν
  γράφουν audit σήμερα και δεν αρχίζουν να γράφουν.

Η εγγυημένη ιδιότητα «ο classifier δεν πετά ποτέ» δεν επιτρέπεται να σπάσει:
καμία νέα διαδρομή που μπορεί να πετάξει.

### 3. `toAuditView`

Μεταφορά του πεδίου, με αμυντική ανάγνωση για τις παλιές εγγραφές
(`?? ''`) — μια εγγραφή προ-T72 δεν επιτρέπεται να ρίξει το endpoint ούτε να
βγάλει `undefined` στο wire.

## Ροή

TDD, RED πρώτα, ένα behavior τη φορά. Το output των test runs μπαίνει στην
αναφορά σου.

## Acceptance

- `pnpm test` και `pnpm test:e2e` πράσινα, `pnpm typecheck` καθαρό.
- Test που δείχνει ότι το `sentPrompt` της εγγραφής περιέχει **και** τον
  αποστολέα **και** το λογοκριμένο θέμα **και** το λογοκριμένο σώμα **και**
  τους δύο οριοθέτες με τον ίδιο nonce.
- Test ότι το `sentPrompt` είναι ίδιο με το `user` που πήρε το
  `client.complete` (ίδιος nonce — όχι ξαναχτισμένο prompt).
- Regression test: όταν το `ctx.summary.subject` και το `ctx.bodyText`
  διαφέρουν από τα λογοκριμένα, **καμία** από τις αυτούσιες τιμές δεν
  εμφανίζεται στο `sentPrompt`.
- Test για breaker ανοιχτό: `sentPrompt === ''`.
- Test για αποτυχία κλήσης: `sentPrompt` γεμάτο.
- Test ότι εγγραφή χωρίς `sentPrompt` (παλιά) γίνεται view με `''`.

## Μην κάνεις

- Μην αφαιρέσεις και μην πάψεις να γράφεις το `redactedInput`.
- Μην αποθηκεύσεις το system prompt ή το JSON schema.
- Μην κάνεις migration ή backfill σε υπάρχουσες εγγραφές.
- Μη λογοκρίνεις, μην περικόψεις και μη «καθαρίσεις» το `sentPrompt`: η αξία
  του είναι ότι είναι **αυτούσιο**. Ό,τι αλλαγή θα ακύρωνε τον έλεγχο.
- Μην αγγίξεις το `findLatestClassification` και τη λογική επαναχρησιμοποίησης.
