# T77 — Δυναμικό enum προτεραιότητας στο LLM schema

    Status: done
    Phase: 15
    depends_on: T75
    blocks: T79

## Στόχος

Όταν ο διαχειριστής έχει ορίσει `zohoDeskPriorities`, το `priority` που κρίνει
το μοντέλο παύει να είναι `Normal | Medium | High` και γίνεται το enum των
`key` της λίστας, με τις περιγραφές τους στο prompt. Με **κενή** λίστα, το
prompt και το schema είναι byte-προς-byte ό,τι ήταν πριν από αυτό το task.

Αυτό το task **δεν** αγγίζει το `act` stage (T78) ούτε τις ρυθμίσεις (T75).

## Το πρόβλημα που λύνει

Διάβασε **D31**, και **D20/T38** για το ίδιο ακριβώς μοτίβο πάνω στα τμήματα.
Το `departmentShape()` και το `departmentSection()` είναι το πρότυπο — διάβασέ
τα πριν γράψεις οτιδήποτε και ακολούθησέ τα.

## Αρχεία

- `apps/api/src/classification/llm/classification.schema.ts`
- `apps/api/src/classification/llm/classification.schema.spec.ts`
- `apps/api/src/classification/llm/prompt.ts`
- `apps/api/src/classification/llm/prompt.spec.ts`
- `apps/api/src/classification/llm/classifier.service.ts` (πέρασμα της λίστας)
- `apps/api/src/classification/llm/classifier.service.spec.ts`
- `apps/api/src/processing/stages/llm.stage.ts` (πέρασμα από το snapshot)
- `apps/api/src/processing/stages/llm.stage.spec.ts`

**Μην αγγίξεις** `act.stage.ts`, `settings.schema.ts`, `apps/web/`.

## Τι να κάνεις

### 1. `buildClassificationSchema` — τρίτη παράμετρος

```ts
buildClassificationSchema(departments, skippedRules, priorities = [])
```

Τρίτη **positional** παράμετρος με default `[]`, συνεπής με τη δεύτερη. Η
συνάρτηση χτίζει σήμερα τέσσερις παραλλαγές shape ανάλογα με το ποιες λίστες
είναι κενές· κράτησε τη λογική διαβάσιμη — το `priority` είναι πεδίο που
**υπάρχει πάντα**, αλλάζει μόνο το enum του, οπότε δεν πολλαπλασιάζει τις
παραλλαγές:

- Κενή λίστα → `z.enum(CLASSIFICATION_PRIORITIES)` **ακριβώς** όπως σήμερα,
  μαζί με το ίδιο `.describe()` και το ίδιο μήνυμα σφάλματος (D13, που παραμένει
  η προεπιλογή).
- Μη κενή → `z.enum(keys)` με `.describe()` χτισμένο από τα `description` της
  λίστας, στο μοτίβο του `categoryLegend`. **Ποτέ** το `zohoPriority` — η τιμή
  του Desk δεν λέει τίποτα στο μοντέλο και προσκαλεί παραίσθηση, ακριβώς όπως
  το `zohoDepartmentId` (`classification.schema.ts:194`).

Το ίδιο πέρασμα και στη `classificationJsonSchema` (γραμμή 367) και στο
`safeParse` του `classifier.service.ts:578`.

### 2. `buildSystemPrompt` — τρίτη παράμετρος

Η γραμμή 114 του `prompt.ts` είναι σήμερα σταθερή:

```
- priority, μία από: Normal | Medium | High. Normal για συνήθη αιτήματα, …
```

Με κενή λίστα μένει **αυτούσια**. Με μη κενή, αντικαθίσταται από τιμές και
περιγραφές της ρύθμισης, στο μοτίβο των `categoryLines` / `departmentSection()`:
`- key: description` ανά γραμμή, χωρίς το `zohoPriority`.

Η εγγύηση απομόνωσης δεν αλλάζει και **πρέπει να το πει το σχόλιο**: η λίστα
προτεραιοτήτων είναι έμπιστη ρύθμιση, το `PromptInput` είναι μη έμπιστα
δεδομένα, και ταξιδεύουν σε ξεχωριστές παραμέτρους (δες το σχόλιο στη γραμμή 82).

### 3. `PROMPT_VERSION` → `'v4'`

Το prompt αλλάζει μορφή, άρα αλλάζει και η έκδοση — αυτό ταυτοποιεί το audit
(D30: το system μέρος δεν αποθηκεύεται, ταυτοποιείται από `promptVersion` και
`settingsVersion`). Ενημέρωσε ό,τι το ελέγχει.

### 4. Πέρασμα από το snapshot

Το `llm.stage.ts` παίρνει τις λίστες από το **immutable settings snapshot** του
job (D17), ποτέ από τον `SettingsService` απευθείας. Ακολούθησε ακριβώς τη
διαδρομή που ήδη ακολουθεί το `zohoDeskDepartments`.

## Acceptance

- Test ότι με **κενή** λίστα το system prompt είναι **ίδιο** με πριν (σύγκρινε
  με το υπάρχον snapshot/expected του `prompt.spec.ts`) και το enum παραμένει
  `CLASSIFICATION_PRIORITIES`.
- Test ότι με μη κενή λίστα το enum του JSON schema είναι **τα keys**, με τη
  σειρά της ρύθμισης.
- Test ότι το `zohoPriority` **δεν εμφανίζεται πουθενά** στο prompt ούτε στο
  JSON schema.
- Test ότι οι περιγραφές της ρύθμισης εμφανίζονται στο prompt αυτούσιες.
- Test ότι τιμή εκτός των keys απορρίπτεται από το `safeParse` με ελληνικό
  μήνυμα (και ότι, με ορισμένη λίστα, το `'High'` απορρίπτεται αν δεν είναι key).
- Test ότι το `PROMPT_VERSION` γράφεται `v4` στο audit.
- Test ότι το stage διαβάζει από το snapshot, όχι από τον `SettingsService`.
- `pnpm test`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην προσθέσεις `priorityConfidence` — το D31 εξηγεί γιατί.
- Μην στείλεις ποτέ το `zohoPriority` στο μοντέλο.
- Μην αλλάξεις το `CLASSIFICATION_PRIORITIES`: μένει ως η προεπιλογή του D13.
- Μην αλλάξεις τη σειρά ή τη διατύπωση των υπόλοιπων γραμμών του prompt — μια
  άσχετη αλλαγή εδώ αλλάζει σιωπηλά κάθε ταξινόμηση.
- Μην αγγίξεις το `act.stage.ts`: η μετάφραση `key` → `zohoPriority` είναι T78.
