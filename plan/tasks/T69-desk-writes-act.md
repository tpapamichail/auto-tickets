# T69 — Act stage: καμία εγγραφή στο Desk, κανονική έκβαση στο Mail

    Status: done
    Phase: 14
    depends_on: T68
    blocks: T70, T71

## Στόχος

Με `deskWritesEnabled: false`, το act stage δεν γράφει τίποτα στο Zoho Desk,
αλλά το `disposeOf` εκτελεί κανονικά ετικέτες, φακέλους και κανόνες
τακτοποίησης. Η Mongo κρατά ρητό ίχνος ότι το μήνυμα έτρεξε σε αυτή τη
λειτουργία (D29).

Διάβασε πρώτα το D29 στο `plan/DECISIONS.md` — αν δεν υπάρχει ακόμη (γράφεται
στο T71), διάβασε αυτό το αρχείο ως την πηγή αλήθειας.

## Αρχεία

- `apps/api/src/processing/stages/act.stage.ts` + `.spec.ts`
- `apps/api/src/processing/stages/finalize.stage.ts` + `.spec.ts`
- `apps/api/src/persistence/schemas/processed-message.schema.ts`
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  + `.spec.ts`
- `apps/api/src/admin/messages.controller.ts` + `.spec.ts`
- `packages/shared/src/admin.ts` (τα wire types της λίστας/λεπτομέρειας)
- `apps/api/test/*.e2e-spec.ts` (μόνο αν υπάρχον e2e σπάει)

**Μην αγγίξεις** `classification/`, `settings.schema.ts` (τελείωσε στο T68),
`apps/web/`, τους Zoho clients, τον poller.

## Τι να κάνεις

### 1. Ο guard, και πού ακριβώς μπαίνει

Στο `ActStageSettings` προσθέτεις το `'deskWritesEnabled'` στο `Pick`.

Η ανάγνωση γίνεται με **fail-safe προς την ενεργή λειτουργία**, αντίστροφα
από το `isShadowMode()`: `settings.deskWritesEnabled !== false`. Ρύθμιση που
δεν διαβάζεται σημαίνει «κανονική λειτουργία», γιατί το επικίνδυνο σενάριο
(εγγραφές που δεν έπρεπε να γίνουν) το φράζει ήδη ο shadow guard από πάνω.
Try/catch όπως το `isShadowMode()`.

Ο guard **δεν** μπαίνει στην κορυφή του `execute()` δίπλα στον shadow guard.
Μπαίνει ανά απόφαση:

- **`CREATE_TICKET`** → μέσα στο `createTicket()`, **μετά** το
  `resolveDepartmentId()` και **πριν** από κάθε I/O (`prepareAttachments`,
  `resolveContactId`, `desk.createTicket`). Η σειρά είναι απαίτηση, όχι
  προτίμηση: το `resolveDepartmentId` είναι καθαρή αναζήτηση χωρίς δίκτυο,
  και το να τρέχει κανονικά σημαίνει ότι η δοκιμαστική λειτουργία επικυρώνει
  **πραγματικά** την αντιστοίχιση τμημάτων — ένα `DepartmentMismatchError`
  εμφανίζεται στη δοκιμή αντί να περιμένει την πρώτη μέρα σε production.
- **`APPEND_TO_TICKET`** → στην αρχή του `appendToTicket()`, πριν το
  `prepareAttachments`.
- **`NEEDS_REVIEW` / `SKIP`** → καμία αλλαγή, δεν άγγιζαν ποτέ το Desk.

Επιστρεφόμενη τιμή και στις δύο περιπτώσεις: `executed: true`, **χωρίς**
`deskTicketId`, με warning `'DESK_WRITES_DISABLED'`.

Το `executed: true` είναι σκόπιμο και σημαντικό: το `executed: false`
σημαίνει **αποκλειστικά** shadow mode σε ολόκληρο το codebase (το finalize
γράφει `shadowMode: !executed`), και δεν επιτρέπεται να αποκτήσει δεύτερη
σημασία. Ένα μήνυμα σε αυτή τη λειτουργία **δεν** είναι shadow: το Zoho Mail
όντως άλλαξε.

### 2. `disposeOf` — καμία απολύτως αλλαγή

Δεν κοιτά το `deskWritesEnabled`. Ετικέτες, φάκελοι, κανόνες τακτοποίησης και
`markAsRead` τρέχουν ακριβώς όπως σήμερα. Αυτό είναι το όλο νόημα του task —
γράψε test που το κλειδώνει.

### 3. Νέο warning

`'DESK_WRITES_DISABLED'` στο `ACT_WARNINGS`, με σχόλιο που εξηγεί ότι **δεν
είναι αστοχία**: είναι ρητή ρύθμιση του χειριστή. Είναι το μόνο warning του
πίνακα με αυτή την ιδιότητα — πες το στο σχόλιο, αλλιώς ο επόμενος
αναγνώστης θα το διαβάσει ως σφάλμα.

### 4. Το ίχνος στη Mongo

Τα warnings **δεν** γράφονται στο `processed_messages` — μόνο στα logs.
Χωρίς δικό του πεδίο, ένα `TICKETED` με `deskTicketId: null` είναι αδιάκριτο
από αποτυχία του Desk, για πάντα. Άρα:

- **`ActResult`** αποκτά `deskWritesEnabled: boolean`, το οποίο το act stage
  θέτει **πάντα** — σε κάθε μονοπάτι, μαζί και στο shadow mode (εκεί γράφεται
  η τιμή της ρύθμισης αυτούσια· η ρύθμιση ίσχυε, απλώς δεν έφτασε να μετρήσει).
  Δεν είναι optional: το finalize δεν επιτρέπεται να μαντεύει.
- **`processed-message.schema.ts`** αποκτά προαιρετικό `deskWritesEnabled`.
  Προαιρετικό ώστε τα υπάρχοντα documents να μην αλλάξουν — όλα έτρεξαν με
  ενεργές εγγραφές, και η απουσία διαβάζεται ως `true`.
- **`markStatus`** το δέχεται και το γράφει, όπως το `shadowMode`.
- **`finalize.stage.ts`** το περνά από το `actResult`, **όχι** από τα
  `ctx.settings`. Το finalize δεν διαβάζει ρυθμίσεις μόνο του — υπάρχει ρητό
  σχόλιο στο αρχείο που το λέει, μην το παραβιάσεις.

### 5. Το wire contract

`packages/shared/src/admin.ts`: το `deskWritesEnabled: boolean` στο
`ProcessedMessageListItem` (το `ProcessedMessageDetail` το κληρονομεί).

`messages.controller.ts`: `deskWritesEnabled: message.deskWritesEnabled ?? true`
— ίδιο μοτίβο με το `skippedRuleKey ?? null`, ώστε τα ιστορικά documents να
απαντούν σωστά χωρίς migration.

## Acceptance

- Test: `deskWritesEnabled: false` + `CREATE_TICKET` → **καμία** κλήση σε
  `desk.*` **και καμία** σε `mail.getOriginalMessage`, αποτέλεσμα
  `executed: true`, χωρίς `deskTicketId`, με `DESK_WRITES_DISABLED`.
- Test: `deskWritesEnabled: false` + `APPEND_TO_TICKET` → καμία κλήση
  `desk.addComment`, ίδιο σχήμα αποτελέσματος.
- Test: `deskWritesEnabled: false` + `CREATE_TICKET` με τμήμα που **δεν**
  αντιστοιχεί → `DepartmentMismatchError`, ακριβώς όπως στην πλήρη
  λειτουργία (κλειδώνει τη σειρά της §1).
- Test: `deskWritesEnabled: false` → το `disposeOf` εκτελεί κανονικά ετικέτα
  και μετακίνηση, για ticketed **και** για SKIP με κανόνα τακτοποίησης.
- Test: `shadowMode: true` **και** `deskWritesEnabled: false` → ο shadow
  guard κερδίζει: `executed: false`, `wouldBe` παρόν, καμία κλήση πουθενά.
- Test: `deskWritesEnabled: true` → byte-for-byte η σημερινή συμπεριφορά σε
  όλα τα μονοπάτια (regression guard).
- Test finalize: το πεδίο φτάνει στο `markStatus` και από τις δύο τιμές, και
  το `shadowMode` παραμένει `!actResult.executed`.
- Test repository: το πεδίο γράφεται· απόν πεδίο σε παλιό document δεν σκάει.
- Test controller: απόν πεδίο → `true` στο wire.
- `pnpm test`, `pnpm test:e2e`, `pnpm typecheck`, `pnpm build`, `pnpm test:web`
  πράσινα.

## Μην κάνεις

- Μην κάνεις το `executed: false` να σημαίνει κάτι άλλο από shadow mode.
- Μην βάλεις τον guard πριν το `resolveDepartmentId` — δες §1.
- Μην αγγίξεις το `disposeOf`, τον shadow guard ή τη σειρά «Mongo πρώτα,
  έκβαση μετά».
- Μην κάνεις το `deskWritesEnabled` να επηρεάζει το status: ένα μήνυμα που
  θα γινόταν ticket γράφεται `TICKETED`. Το ότι δεν υπάρχει ticket id το λέει
  το νέο πεδίο, όχι μια τέταρτη τιμή status.
- Μην γράψεις migration script για τα υπάρχοντα documents.
