# T65 — Act stage: η έκβαση του κανόνα υπερισχύει, `skippedRuleKey` στη Mongo

    Status: done
    Phase: 13
    depends_on: T63, T64
    blocks: T67

## Στόχος

Το `disposeOf` εκτελεί την έκβαση του κανόνα όταν το SKIP κουβαλά
`skippedRuleKey` (T64), με fallback στην προεπιλεγμένη έκβαση του D24 σε
κάθε άλλη περίπτωση. Το finalize γράφει το κλειδί στο `processed_messages`
— ιχνηλασιμότητα από τη Mongo, όχι από τα logs.

Διάβασε πρώτα το D28 στο `plan/DECISIONS.md`.

## Αρχεία

- `apps/api/src/processing/stages/act.stage.ts` + `.spec.ts`
- `apps/api/src/processing/stages/finalize.stage.ts` + `.spec.ts`
- `apps/api/src/persistence/schemas/processed-message.schema.ts`
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  + `.spec.ts`
- `packages/shared/src/message.ts` (προαιρετικό `skippedRuleKey` στο wire
  type του μηνύματος)
- `apps/api/src/processing/stages/llm.stage.ts` + `.spec.ts` (**μόνο** το
  κενό του replay — δες §5)

**Μην αγγίξεις** `classification/`, `settings.schema.ts`, `decide.stage.ts`,
`apps/web/`, τους Zoho clients.

## Τι να κάνεις

### 1. `disposeOf` για SKIP με κανόνα

Στο `act.stage.ts`: όταν `decision.kind === 'SKIP'` και υπάρχει
`skippedRuleKey`, αναζήτησε τον κανόνα στο `ctx.settings.zohoMailSkippedRules`
(ίδιο snapshot — D17).

- **Βρέθηκε** → η έκβαση εκτελείται με τα δεδομένα **του κανόνα**:
  `disposition`, `folderId`, `labelId`. Ίδια δομή με το υπάρχον `dispose()`
  (ετικέτα πρώτα, μετά μετακίνηση, καμία αποτυχία σκέλους δεν ακυρώνει το
  άλλο, `LABEL_NOT_CONFIGURED`/`FOLDER_NOT_CONFIGURED` σε απόν id) —
  προτίμησε refactor του `dispose()` ώστε να δέχεται «στόχους έκβασης» από
  δύο πηγές (DISPOSITION_TARGETS ή κανόνας) αντί για δεύτερο αντίγραφο της
  λογικής.
- **Δεν βρέθηκε** → warning νέου κωδικού `SKIPPED_RULE_NOT_FOUND` στο
  `ACT_WARNINGS`, log error, και **fallback στην προεπιλεγμένη έκβαση**
  skipped — όχι εξαίρεση, όχι NEEDS_REVIEW (D28 εξηγεί τη διαφορά από το
  `DepartmentMismatchError`).

### 2. `markAsRead` ανά κανόνα

Για έκβαση **κανόνα**: το `markAsRead` του κανόνα κυβερνά πλήρως (D28).

- `markAsRead: true` → εκτελείται **μόνο** όταν όλα τα σκέλη που ζήτησε το
  disposition του κανόνα εφαρμόστηκαν επιτυχώς (κανένα warning σκέλους).
  Ισχύει και για `label`-μόνο κανόνα — αυτή είναι η ρητή απόκλιση από το
  D24, δικαιολογημένη στο D28.
- `markAsRead: false` → **καμία** σήμανση, ακόμη και μετά από επιτυχή
  μετακίνηση.

Η **προεπιλεγμένη** διαδρομή (SKIP χωρίς κλειδί, NEEDS_REVIEW, ticketed)
κρατά αυτούσια τη σημερινή συμπεριφορά: markAsRead μόνο μετά από επιτυχή
μετακίνηση, ποτέ σε σκέτη ετικέτα.

### 3. Shadow mode

Καμία αλλαγή στους guards: το `disposeOf` ήδη επιστρέφει `applied: []` σε
shadow mode πριν φτάσει σε οποιαδήποτε λογική κανόνα.

### 4. `skippedRuleKey` στο `processed_messages`

- Schema: προαιρετικό string πεδίο `skippedRuleKey` (default απόν — τα
  υπάρχοντα documents δεν αλλάζουν).
- `markStatus`: δέχεται το κλειδί και το γράφει όταν υπάρχει· σε κάθε άλλη
  έκβαση γράφει ρητό `null` (ίδιο μοτίβο με το πεδίο `decision`, ώστε ένα
  replay να μην κληρονομεί κλειδί από προηγούμενη απόπειρα).
- `finalize.stage.ts`: περνά το `decision.kind === 'SKIP' ?
  decision.skippedRuleKey ?? null : null`. Γράφεται ό,τι **αποφασίστηκε**,
  πριν και ανεξάρτητα από την έκβαση (D28) — η σειρά «Mongo πρώτα, έκβαση
  μετά» δεν αλλάζει.
- `packages/shared/src/message.ts`: το προαιρετικό πεδίο στο wire type,
  ώστε μελλοντικό UI να το διαβάζει χωρίς νέα αλλαγή συμβολαίου.

### 5. Το replay του llm stage βλέπει και τους κανόνες

Εύρημα του T64: το `replayStoredClassification()` του `llm.stage.ts` χτίζει
το schema επικύρωσης **μόνο** από τα τμήματα:

```ts
const parsed = buildClassificationSchema(departments).safeParse(stored);
```

Με ορισμένους κανόνες, η αποθηκευμένη ταξινόμηση κουβαλά
`skippedRule`/`skippedRuleConfidence` και το `strictObject` την απορρίπτει →
κάθε retry ξαναρωτά το μοντέλο. Fail-open, αλλά ακυρώνει την εγγύηση «μία
ταξινόμηση ανά μήνυμα» για τα rule-configured περιβάλλοντα.

Διόρθωση: διάβασε το `zohoMailSkippedRules` από το snapshot με τον ίδιο
αμυντικό τρόπο που διαβάζονται τα departments εκεί, και πέρασέ το ως 2η
παράμετρος στο `buildClassificationSchema`. Τίποτα άλλο στο αρχείο.

## Acceptance

- Test: SKIP με κλειδί κανόνα `move`+folderId → μετακίνηση στον φάκελο
  **του κανόνα**, όχι στον προεπιλεγμένο του D24.
- Test: κανόνας `label` → ετικέτα του κανόνα, καμία μετακίνηση.
- Test: κανόνας `both` → και τα δύο, ετικέτα πρώτα (σειρά όπως στο υπάρχον
  test του D24).
- Test: κανόνας `label` με `markAsRead: true` → σήμανση διαβασμένου μετά
  από επιτυχή ετικέτα (η απόκλιση του D28).
- Test: κανόνας `move` με `markAsRead: false` → **καμία** σήμανση παρότι η
  μετακίνηση πέτυχε.
- Test: `markAsRead: true` αλλά η μετακίνηση απέτυχε → καμία σήμανση, το
  μήνυμα μένει αδιάβαστο και ορατό.
- Test: κλειδί που δεν υπάρχει στο snapshot → `SKIPPED_RULE_NOT_FOUND` +
  προεπιλεγμένη έκβαση skipped.
- Test: SKIP **χωρίς** κλειδί → προεπιλεγμένη έκβαση, byte-for-byte η
  σημερινή συμπεριφορά (regression guard).
- Test: shadow mode με κλειδί κανόνα → `applied: []`, καμία κλήση Zoho.
- Test finalize: SKIP με κλειδί → το `markStatus` καλείται με το κλειδί·
  SKIP χωρίς κλειδί και CREATE_TICKET → `null`.
- Test repository: το πεδίο γράφεται και καθαρίζεται (ρητό `null`).
- `pnpm test`, `pnpm test:e2e`, `pnpm typecheck`, `pnpm build` πράσινα (και
  `pnpm test:web` αφού αγγίζεις `packages/shared`).

## Μην κάνεις

- Μην εφαρμόσεις κανόνες σε NEEDS_REVIEW, ticketed ή στα SKIP του rule
  engine (αυτά δεν έχουν ποτέ `skippedRuleKey` — D28).
- Μην προσθέσεις δεύτερο σημείο ελέγχου `SHADOW_MODE`.
- Μην κάνεις την αποτυχία σκέλους έκβασης μοιραία — ίδιο συμβόλαιο με
  σήμερα: warning, το status δεν αλλάζει.
- Μην ελέγξεις ύπαρξη φακέλου/ετικέτας του κανόνα στο Zoho — το act stage
  ανέχεται άκυρο στόχο με warning (D28).
- Μην αλλάξεις τη σειρά «Mongo πρώτα, έκβαση μετά» του finalize.
