# T38 — Το LLM επιλέγει τμήμα

    Status: done
    Phase: 9
    depends_on: T37
    blocks: T39

## Στόχος

Το `ClassificationSchema` και το system prompt παύουν να είναι στατικά: όταν ο
διαχειριστής έχει ορίσει τμήματα (T37), το μοντέλο βλέπει enum των `key` τους
και επιστρέφει `department` + `departmentConfidence`. Κάτω από το κατώφλι →
`NEEDS_REVIEW`.

## Το πρόβλημα που λύνει

Η λίστα τμημάτων είναι δεδομένα ρύθμισης, αλλά το schema που τη διαφημίζει στο
μοντέλο είναι κώδικας. Πρέπει να χτίζεται ανά κλήση από το snapshot του job.

## Αρχεία

- `src/classification/llm/classification.schema.ts`
- `src/classification/llm/prompt.ts`
- `src/classification/llm/prompt.spec.ts`
- `src/classification/llm/classifier.service.ts`
- `src/classification/llm/classifier.service.spec.ts`
- `src/processing/pipeline.types.ts` (νέος `NeedsReviewReason`)
- `src/processing/stages/decide.stage.ts` (+ spec) — μόνο η κατάταξη του λόγου

**Μην αγγίξεις** το `src/processing/stages/act.stage.ts` — είναι το T39.

## Τι να κάνεις

### 1. Το schema γίνεται συνάρτηση

Σήμερα `ClassificationSchema` και `CLASSIFICATION_JSON_SCHEMA` είναι top-level
`const`. Γίνονται συναρτήσεις με είσοδο τη λίστα τμημάτων:

```ts
export function buildClassificationSchema(departments: readonly DepartmentMapping[]) { … }
export function buildClassificationJsonSchema(departments: readonly DepartmentMapping[]) { … }
```

- **Κενή λίστα → κανένα νέο πεδίο.** Το schema είναι byte-για-byte ό,τι ήταν
  πριν. Αυτή είναι η εγγύηση της αβλαβούς μετάβασης του T37.
- **Μη κενή λίστα** → δύο πεδία στο `z.strictObject`:
  - `department: z.enum(keys)` — τα `key`, ποτέ τα Zoho IDs. Ένα ID 18 ψηφίων
    δεν φέρει νόημα για το μοντέλο και προσκαλεί παραίσθηση.
  - `departmentConfidence: z.number().min(0).max(1)`.
- Το `strictObject` και το `additionalProperties: false` μένουν. Το
  `toStrictJsonSchema()` εφαρμόζεται όπως πριν — μην αντιγράψεις τη λογική του,
  κάλεσέ την.
- Κράτα το `deepFreeze` του αποτελέσματος.

Το `Classification` type γίνεται ένωση/υπερσύνολο με τα δύο πεδία προαιρετικά
(`department?: string`, `departmentConfidence?: number`), ώστε οι καταναλωτές
να μεταγλωττίζονται και στις δύο διαμορφώσεις.

**Μην** χτίσεις cache των schemas κλειδωμένο σε παγκόσμια κατάσταση. Αν το
θεωρείς απαραίτητο για επιδόσεις, κλείδωσέ το στο `settingsVersion` — αλλά η
απλή ανακατασκευή ανά job είναι αποδεκτή· ένα `z.object` κοστίζει
ασύγκριτα λιγότερο από μια κλήση HTTP προς το LLM.

### 2. Το system prompt γίνεται συνάρτηση

Το `SYSTEM_PROMPT` είναι σήμερα module-level string, ρητά σχολιασμένο ως
στατικό ώστε να είναι cacheable prefix (D10). Γίνεται
`buildSystemPrompt(departments)`, με τις γραμμές των τμημάτων χτισμένες όπως
ήδη χτίζονται οι `categoryLines` — `key` και `description` αυτούσια.

Το `buildClassificationPrompt` δέχεται τη λίστα ως **ξεχωριστή παράμετρο**, όχι
μέσα στο `PromptInput`: το `PromptInput` είναι δεδομένα του email (μη έμπιστα,
περνούν escaping), η λίστα είναι ρύθμιση (έμπιστη, μπαίνει στο system μέρος).
Μην τα ανακατέψεις.

**Το τίμημα, γραμμένο στον κώδικα:** το caching prefix παύει να είναι καθολικά
σταθερό. Παραμένει σταθερό όσο δεν αλλάζουν τα τμήματα — δηλαδή για κάθε
πρακτικό σκοπό. Σχολίασέ το εκεί που ήταν το παλιό σχόλιο περί στατικότητας.

Η ουσιαστική εγγύηση **δεν** αλλάζει και πρέπει να παραμείνει ρητή στα tests:
καμία συμβολοσειρά από το email δεν φτάνει ποτέ στο system μέρος.

`PROMPT_VERSION` → `'v2'`, σε κάθε περίπτωση, ακόμη και με κενή λίστα: άλλαξε ο
τρόπος παραγωγής, και το audit πρέπει να ξεχωρίζει τα «πριν» από τα «μετά».

### 3. Η απόφαση

Στο `decideFromClassification` — την καθαρή συνάρτηση που καλείται και από το
retry του `llm` stage — μετά τον υπάρχοντα έλεγχο confidence και **μόνο** στο
μονοπάτι που θα κατέληγε σε `CREATE_TICKET`:

- Αν η λίστα τμημάτων είναι κενή → τίποτα δεν αλλάζει.
- Αλλιώς, αν `departmentConfidence < llmDepartmentConfidenceThreshold` →
  `needsReview('LOW_DEPARTMENT_CONFIDENCE', …)`.
- Άκυρο ή απόν κατώφλι → `NEEDS_REVIEW`, όπως ακριβώς κάνει ήδη το
  `readThreshold` για τα άλλα δύο. Fail-safe, ποτέ σιωπηλή διέλευση.
- Το detail ακολουθεί τη μορφή του υπάρχοντος: τιμή βεβαιότητας και το `key`.
  **Ποτέ** περιεχόμενο email.

Πρόσθεσε `'LOW_DEPARTMENT_CONFIDENCE'` στο `NEEDS_REVIEW_REASONS`.

Στο `decide.stage.ts`, ο νέος λόγος **δεν** μπαίνει στα `FALLBACK_REASONS`:
είναι κρίση του μοντέλου, όχι τεχνική αστοχία — ίδια κατηγορία με το
`LOW_CONFIDENCE`, άρα `decisionPath: 'LLM'`.

Το `LlmClassifierSettings` επεκτείνεται με `zohoDeskDepartments` και
`llmDepartmentConfidenceThreshold`.

### 4. Καμία νέα διαδρομή σφάλματος

Ο `LlmClassifierService` **δεν πετά ποτέ** — αυτό δεν αλλάζει. Ένα μοντέλο που
επιστρέφει `department` εκτός enum πιάνεται ήδη από το `safeParse` και βγάζει
`LLM_INVALID_OUTPUT`. Μη γράψεις δεύτερο δίχτυ για την ίδια περίπτωση.

## Acceptance

- Test ότι με **κενή** λίστα το παραγόμενο JSON schema είναι ίσο με το
  σημερινό — κανένα πεδίο `department`.
- Test ότι με δύο τμήματα το enum περιέχει ακριβώς τα δύο `key`, με τη σειρά
  της ρύθμισης, και **κανένα** Zoho ID δεν εμφανίζεται πουθενά στο prompt ή στο
  schema. Αυτό είναι ρητό assertion, όχι υπονοούμενο.
- Test ότι κάθε `description` της ρύθμισης εμφανίζεται στο system prompt.
- Test ότι το system prompt δεν περιέχει ποτέ κείμενο του email (το υπάρχον
  test για prompt injection πρέπει να μείνει πράσινο, προσαρμοσμένο στη νέα
  υπογραφή).
- Test ότι `departmentConfidence` κάτω από το κατώφλι δίνει
  `NEEDS_REVIEW/LOW_DEPARTMENT_CONFIDENCE`, ενώ πάνω δίνει `CREATE_TICKET`.
- Test ότι το κατώφλι διαβάζεται από τις ρυθμίσεις και όχι από σταθερά.
- Test ότι απόν/άκυρο κατώφλι δίνει `NEEDS_REVIEW`.
- Test ότι χαμηλό `departmentConfidence` σε μήνυμα που **δεν** είναι support
  request καταλήγει σε `SKIP` όπως πριν — ο έλεγχος τμήματος δεν παρεμβαίνει σε
  μονοπάτι που δεν φτιάχνει ticket.
- Test ότι το `promptVersion` γράφεται `v2` στο audit.
- Ενημέρωσε το test `prompt.spec.ts` που σήμερα επιβάλλει «δεν ορίζει καθόλου
  πεδίο department (D3)». **Μην το σβήσεις** — μετάτρεψέ το ώστε να επιβάλλει
  τη νέα συμπεριφορά και στις δύο διαμορφώσεις, με σχόλιο που παραπέμπει στη
  D20 και εξηγεί γιατί άλλαξε.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μη βάλεις Zoho department IDs στο prompt ή στο schema.
- Μην κάνεις το `department` υποχρεωτικό πεδίο του TS τύπου — σπάει τη
  διαμόρφωση κενής λίστας.
- Μην αλλάξεις τα υπάρχοντα κατώφλια ή τη λογική τους.
- Μην αγγίξεις το `act.stage.ts` (T39) ούτε το `settings.schema.ts` (T37).
- Μη διαβάσεις `SettingsService` μέσα σε stage ή στον classifier — οι ρυθμίσεις
  φτάνουν μόνο από το snapshot του job (D17).
