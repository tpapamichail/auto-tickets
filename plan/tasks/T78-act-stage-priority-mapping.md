# T78 — Μετάφραση προτεραιότητας στο act stage

    Status: done
    Phase: 15
    depends_on: T75
    blocks: T79

## Στόχος

Το `act` stage μεταφράζει το `key` που έκρινε το μοντέλο στην τιμή
`zohoPriority` που δέχεται το Desk, πριν το `createTicket`. Με **κενή** λίστα
η συμπεριφορά είναι ακριβώς η σημερινή: η τιμή πάει αυτούσια (D13).

## Το πρόβλημα που λύνει

Διάβασε **D31**. Το `resolveDepartmentId` (`act.stage.ts:511-530`) είναι το
πρότυπο — διάβασέ το πριν γράψεις οτιδήποτε, μαζί με το σχόλιο του D29 στις
γραμμές 419-428 για το γιατί η **θέση** του lookup μέσα στη μέθοδο είναι
απαίτηση και όχι προτίμηση.

## Αρχεία

- `apps/api/src/processing/stages/act.stage.ts`
- `apps/api/src/processing/stages/act.stage.spec.ts`
- `apps/api/src/processing/pipeline.types.ts` (αν το `ActStageSettings`
  χρειάζεται το νέο κλειδί)
- `packages/shared/src/message.ts` (πλάτυνση του τύπου, §0)
- `apps/api/src/zoho/desk/dto/ticket.dto.ts` (πλάτυνση του τύπου, §0)
- `apps/api/src/classification/llm/classification.schema.ts` (**μόνο** η
  αφαίρεση του cast στο `priorityField()`, τίποτε άλλο)

**Μην αγγίξεις** το `prompt.ts`, το `settings.schema.ts`, το `apps/web/`, ούτε
οτιδήποτε άλλο μέσα στο `classification/`.

## Τι να κάνεις

### 0. Πρώτα: ο τύπος να λέει την αλήθεια

Το T77 άφησε ένα `as unknown as` μέσα στο `priorityField()`
(`classification.schema.ts`), επειδή το `ClassificationResult.priority` του
`packages/shared/src/message.ts` δηλώνει ακόμη `ClassificationPriority` — το
picklist του D13 — ενώ σε runtime η τιμή είναι πλέον ένα `key` της ρύθμισης.

Διάβασε την ενότητα «Ο τύπος οφείλει να λέει την αλήθεια» του **D31**. Ένα cast
που κρύβει τη διαφορά είναι χειρότερο από πλατύτερο τύπο: ο compiler σταματά να
ελέγχει **και** ισχυρίζεται ότι ελέγχει.

- `ClassificationResult.priority` → `string`, όπως ακριβώς το `department` του
  D20 στο ίδιο αρχείο.
- `CreateTicketInput.priority` (και το αδελφό πεδίο του `ticket.dto.ts`) → `string`.
- Αφαίρεσε το `as unknown as` από το `priorityField()`. Αν κάτι άλλο σπάει,
  αυτό είναι ακριβώς η πληροφορία που το cast έκρυβε — διόρθωσέ το, μην το
  ξανακρύψεις.
- Το `CLASSIFICATION_PRIORITIES` και ο τύπος `ClassificationPriority`
  **μένουν** — είναι η προεπιλογή του D13 και το enum που παράγει το schema με
  κενή λίστα. Παύουν μόνο να είναι ο τύπος του πεδίου.

### 1. `resolvePriority(settings, classification): string`

Ακριβώς στο μοτίβο του `resolveDepartmentId`:

- Λίστα κενή ή απούσα → επίστρεψε `classification.priority` **αυτούσιο**. Αυτό
  είναι το D13 και παραμένει η προεπιλογή· καμία μετάφραση, κανένα lookup.
- Αλλιώς, βρες το entry με `key === classification.priority` και επίστρεψε το
  `zohoPriority` του.
- Χωρίς αντιστοίχιση → **`PriorityMismatchError`**, νέα κλάση δίπλα στο
  `DepartmentMismatchError` (γραμμή 111) και με το ίδιο σχήμα. **Ποτέ σιωπηλό
  fallback** στην πρώτη τιμή ή σε προεπιλογή — το D31 το απορρίπτει ρητά: η
  ασυμφωνία σημαίνει ότι το μοντέλο αγνόησε το structured output (D10) και
  αυτό είναι λόγος ανθρώπινου ελέγχου, όχι λόγος να μαντέψουμε.

### 2. Η θέση της κλήσης

Το `resolvePriority` καλείται **μαζί με** το `resolveDepartmentId`, δηλαδή
**πριν** τον guard του `deskWritesEnabled` (γραμμή 426). Είναι καθαρή αναζήτηση
χωρίς δίκτυο, και η θέση της είναι η ίδια απαίτηση του D29: η δοκιμαστική
λειτουργία πρέπει να επικυρώνει **πραγματικά** την αντιστοίχιση — ένα
`PriorityMismatchError` οφείλει να εμφανιστεί στη δοκιμή, όχι την πρώτη μέρα σε
production. Κάτω από εκείνη τη γραμμή αρχίζει το I/O και τίποτα από αυτό δεν
επιτρέπεται να συμβεί.

Στο `createTicket` το `priority: classification.priority` γίνεται
`priority: resolvedPriority`. Ενημέρωσε το σχόλιο της γραμμής 442 — το «D13:
καμία μετάφραση» παύει να ισχύει καθολικά και γίνεται «D13 όταν η λίστα είναι
κενή, D31 αλλιώς».

### 3. Ίχνος

Το `PriorityMismatchError` οδηγεί σε `NEEDS_REVIEW` μέσα από το υπάρχον
μονοπάτι σφαλμάτων του stage — μην φτιάξεις δεύτερο. Το μήνυμα λέει **ποιο key**
γύρισε το μοντέλο και **ποια keys** ήταν διαθέσιμα.

## Acceptance

- Test ότι με **κενή** λίστα το `createTicket` παίρνει το `classification.priority`
  αυτούσιο (`'High'` → `'High'`).
- Test ότι με ορισμένη λίστα το `createTicket` παίρνει το `zohoPriority` του
  entry, όχι το `key` (π.χ. `critical` → `Urgent`).
- Test ότι `key` εκτός λίστας → `PriorityMismatchError` και το μήνυμα περιέχει
  το key του μοντέλου.
- Test ότι το `PriorityMismatchError` καταλήγει σε `NEEDS_REVIEW`, όχι σε
  σιωπηλή απόρριψη ούτε σε ticket με λάθος priority.
- Test ότι το lookup τρέχει **και σε shadow mode / με `deskWritesEnabled: false`**
  — δηλαδή ότι λάθος αντιστοίχιση φαίνεται στη δοκιμή (D29).
- Test ότι σε shadow mode **δεν** γίνεται καμία κλήση προς το Desk.
- Κανένα `as unknown as` δεν απομένει γύρω από το `priority` — ούτε στο
  `priorityField()`, ούτε καινούργιο κάπου αλλού.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην βάλεις fallback σε προεπιλεγμένη προτεραιότητα (D31).
- Μην μετακινήσεις τον guard του `deskWritesEnabled` — η θέση του είναι απόφαση
  (D29), όχι τυχαία.
- Μην στείλεις το `key` στο Desk όταν υπάρχει λίστα· είναι εσωτερικό slug.
- Μην αγγίξεις τη λογική των tags, των attachments ή του thread map.
