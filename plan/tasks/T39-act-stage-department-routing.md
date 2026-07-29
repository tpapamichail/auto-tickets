# T39 — Το ticket πάει στο τμήμα που επέλεξε το LLM

    Status: done
    Phase: 9
    depends_on: T37, T38
    blocks: T40

## Στόχος

Το `act` stage μεταφράζει το `key` που επέστρεψε το μοντέλο σε Zoho department
ID και δημιουργεί εκεί το ticket. Η μετάφραση είναι deterministic — καμία κρίση
δεν γίνεται εδώ.

## Αρχεία

- `src/processing/stages/act.stage.ts`
- `src/processing/stages/act.stage.spec.ts`
- `test/e2e/pipeline.e2e-spec.ts`

**Μην αγγίξεις** `classification.schema.ts`, `prompt.ts`, `classifier.service.ts`
(T38) ή `settings.schema.ts` (T37).

## Τι να κάνεις

### 1. Η επιλογή του department

Το `ActStageSettings` επεκτείνεται με `zohoDeskDepartments`. Στο `createTicket`,
εκεί που σήμερα υπάρχει το
`requireSetting(settings, 'zohoDeskDefaultDepartmentId')`:

- **Κενή λίστα** → ό,τι ακριβώς γίνεται σήμερα: το προεπιλεγμένο τμήμα.
- **Μη κενή λίστα** → βρες το entry με `key === classification.department` και
  πάρε το `zohoDepartmentId` του.

Ο έλεγχος μένει **πριν** από κάθε I/O, όπως τώρα. Το σχόλιο εξηγεί ακόμη τον
λόγο: κενό id θα απέρριπτε το Desk αφού θα είχε ήδη δημιουργηθεί η επαφή.

Αντικατάστησε το σχόλιο «D3 — ένα department, από τις ρυθμίσεις· δεν το
αποφασίζει το LLM» με αναφορά στη **D20** και στη νέα ροή.

### 2. Το ασύμβατο snapshot

Αν η λίστα δεν είναι κενή και το `classification.department` λείπει ή δεν
αντιστοιχεί σε καμία γραμμή, **πέτα σφάλμα** στο μοτίβο του `MissingSettingError`.

Το pipeline μετατρέπει την αστοχία stage σε `NEEDS_REVIEW` — υπάρχει ήδη e2e
test γι' αυτό. Έτσι το μήνυμα καταλήγει σε ανθρώπινο μάτι, ποτέ σιωπηλά στο
προεπιλεγμένο τμήμα.

Στην πράξη είναι αδύνατο: το enum του T38 χτίζεται από την ίδια λίστα, μέσα από
το **ίδιο immutable snapshot** του job (D17), και το `safeParse` απορρίπτει
οτιδήποτε εκτός enum. Είναι δίχτυ για την περίπτωση που κάποιος μελλοντικά
σπάσει αυτή τη σύζευξη — γι' αυτό το μήνυμα σφάλματος πρέπει να λέει ότι
schema και ρύθμιση αποκλίνουν, όχι απλώς «άγνωστο τμήμα».

**Ποτέ fallback στο default σε αυτή την περίπτωση.** Ένα ticket στο λάθος τμήμα
που κανείς δεν ξέρει ότι είναι λάθος είναι χειρότερο από ένα ticket σε review.

### 3. Το προεπιλεγμένο τμήμα δεν είναι πια καθολικό

Όταν η λίστα είναι μη κενή, το `zohoDeskDefaultDepartmentId` δεν χρησιμοποιείται
στη δημιουργία ticket. Παραμένει `required` ρύθμιση και δεν το αγγίζεις —
απαντά στο «πού πάει το ticket όταν δεν υπάρχει αντιστοίχιση».

Δεν χρειάζεται πια `requireSetting` γι' αυτό στο μονοπάτι της λίστας. Μη
διατηρήσεις τεχνητά την κλήση για να περάσει κάποιο παλιό test — αν ένα test
απαιτεί την παλιά συμπεριφορά σε νέα διαμόρφωση, διόρθωσε το test και εξήγησε.

## Acceptance

- Test ότι με κενή λίστα το payload του `createTicket` φέρει το
  `zohoDeskDefaultDepartmentId` — το υπάρχον test «στέλνει το department από το
  config» πρέπει να μείνει πράσινο.
- Test ότι με λίστα δύο τμημάτων και `department: 'sales'`, το payload φέρει το
  `zohoDepartmentId` της γραμμής `sales` — και **όχι** το προεπιλεγμένο.
- Test για το δεύτερο τμήμα, ώστε να μην περνά από τύχη λόγω σειράς.
- Test ότι `department` που δεν υπάρχει στη λίστα → σφάλμα, **καμία** κλήση
  `createTicket`, καμία κλήση `createContact`.
- Test ότι στο shadow mode τίποτα δεν αλλάζει: καμία κλήση προς το Desk,
  ανεξάρτητα από τη λίστα.
- Test ότι `NEEDS_REVIEW` και `SKIP` παραμένουν χωρίς καμία ενέργεια προς Desk.
- E2E στο `pipeline.e2e-spec.ts`: με ρυθμισμένη λίστα και mocked LLM που
  επιστρέφει `department: 'technical'` με υψηλό `departmentConfidence`, το
  ticket δημιουργείται στο ID του technical· με χαμηλό `departmentConfidence` το
  μήνυμα καταλήγει `NEEDS_REVIEW` στον φάκελο `/Review` και **κανένα** ticket
  δεν δημιουργείται.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην κάνεις fallback στο προεπιλεγμένο τμήμα όταν η αντιστοίχιση αποτυγχάνει.
- Μη βάλεις καμία κρίση στο `act` — η επιλογή έγινε στο classification, εδώ
  γίνεται μόνο αναζήτηση σε λίστα.
- Μην αλλάξεις το ποιο stage ελέγχει το `shadowMode` ούτε τη σειρά
  Mongo-πρώτα / μετακίνηση-φακέλου-μετά.
- Μην προσθέσεις πεδίο `department` στο `CreateTicketInput` πέρα από το
  υπάρχον `departmentId` — ο Desk client μένει χαζός HTTP wrapper.
