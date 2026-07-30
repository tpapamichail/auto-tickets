# T64 — Το LLM ταιριάζει κανόνα τακτοποίησης μέσα στην ίδια κλήση

    Status: done
    Phase: 13
    depends_on: T63
    blocks: T65

## Στόχος

Όταν η λίστα `zohoMailSkippedRules` (T63) δεν είναι κενή, το schema και το
prompt της ταξινόμησης αποκτούν `skippedRule` + `skippedRuleConfidence`, και
ο classifier μεταφράζει το ταίριασμα σε `skippedRuleKey` πάνω στην απόφαση
SKIP. Μοτίβο D20/T38 αυτούσιο — καμία δεύτερη κλήση προς το μοντέλο.

Διάβασε πρώτα το D28 στο `plan/DECISIONS.md`.

## Αρχεία

- `apps/api/src/classification/llm/classification.schema.ts` + `.spec.ts`
- `apps/api/src/classification/llm/prompt.ts` + `.spec.ts`
- `apps/api/src/classification/llm/classifier.service.ts` + `.spec.ts`
- `apps/api/src/processing/pipeline.types.ts` (+ `.spec.ts` αν έχει σχετικά
  assertions)
- `packages/shared/src/message.ts` **μόνο** αν το `ClassificationResult` του
  wire contract απαιτεί τα δύο νέα προαιρετικά πεδία για να περάσουν τα
  compile-time assertions ταυτότητας.

**Μην αγγίξεις** `act.stage.ts`, `finalize.stage.ts`, `decide.stage.ts`,
`settings.schema.ts`, `apps/web/`.

## Τι να κάνεις

### 1. Schema builder

Οι builders (`buildClassificationSchema`, `buildClassificationJsonSchema`)
παίρνουν πλέον και τη λίστα κανόνων (νέα παράμετρος δίπλα στα
`departments`). Με κενή λίστα το schema είναι **byte-for-byte** ό,τι ήταν —
η εγγύηση της αβλαβούς μετάβασης, όπως στο D20.

Με μη κενή λίστα προστίθενται:

- `skippedRule`: enum από τα `key` των κανόνων **+ `none`**, με
  `describe` που χτίζει legend `key = description` (μοτίβο του
  `department`) και λέει ρητά: `none` όταν κανένας κανόνας δεν ταιριάζει
  **ή** όταν το email είναι αίτημα υποστήριξης.
- `skippedRuleConfidence`: number 0–1, describe στο μοτίβο του
  `departmentConfidence`.

Ο τύπος `Classification` αποκτά τα δύο πεδία **προαιρετικά**, όπως τα
`department`/`departmentConfidence`.

### 2. Prompt

Στο `prompt.ts`, νέο section στο μοτίβο του `departmentSection()`: κενό
string με κενή λίστα, αλλιώς οι κανόνες ως γραμμές `- key: description` και
οδηγία ότι το ταίριασμα αφορά **μόνο** email που δεν είναι αιτήματα
υποστήριξης, με `none` και χαμηλό confidence ως αποδεκτές απαντήσεις.

Η λίστα κανόνων είναι **έμπιστη ρύθμιση**: ταξιδεύει σε ξεχωριστή παράμετρο
από το `PromptInput`, μπαίνει μόνο στο system μέρος — ίδια εγγύηση με τα
τμήματα (D20). `PROMPT_VERSION` → `'v3'`.

### 3. Classifier

Ο `classifier.service.ts` περνά τη λίστα κανόνων από το settings snapshot
του job στους builders (εκεί που ήδη περνά τα `departments`).

Στο μονοπάτι που παράγει `SKIP` (`isSupportRequest: false` με confidence
πάνω από το κατώφλι NOT_SUPPORT): αν `skippedRule` υπάρχει, δεν είναι
`none`, **και** `skippedRuleConfidence >= llmSkippedRuleConfidenceThreshold`
(από το ίδιο snapshot, fail-safe ανάγνωση στο μοτίβο των άλλων κατωφλιών) →
η απόφαση γίνεται `{ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST',
skippedRuleKey }`. Αλλιώς SKIP χωρίς κλειδί — **ποτέ** NEEDS_REVIEW εξαιτίας
του ταιριάσματος (D28: αμφισβητείται μόνο το συρτάρι, όχι η απόφαση).

### 4. `Decision`

Στο `pipeline.types.ts`, το SKIP variant αποκτά προαιρετικό πεδίο:

```ts
| { kind: 'SKIP'; reason: SkipReason; detail?: string; skippedRuleKey?: string }
```

Κανένας άλλος καταναλωτής δεν αλλάζει σε αυτό το task.

## Acceptance

- Test schema: κενή λίστα κανόνων → κανένα νέο πεδίο (ίδιο schema με πριν)·
  μη κενή → enum με τα keys + `none`, τιμή εκτός enum → schema-miss.
- Test schema: κανόνες **και** τμήματα μαζί → και τα τέσσερα δυναμικά πεδία
  συνυπάρχουν.
- Test JSON schema: strict μετασχηματισμός καλύπτει τα νέα πεδία
  (`required`, `additionalProperties: false`).
- Test prompt: κενή λίστα → το prompt δεν αναφέρει κανόνες· μη κενή → οι
  γραμμές `key: description` υπάρχουν, τα Zoho IDs **όχι**.
- Test prompt: `PROMPT_VERSION === 'v3'`.
- Test classifier: NOT_SUPPORT με ταίριασμα πάνω από το κατώφλι → SKIP με
  `skippedRuleKey`.
- Test classifier: `skippedRule: 'none'` → SKIP χωρίς κλειδί.
- Test classifier: confidence κάτω από το κατώφλι → SKIP χωρίς κλειδί,
  **όχι** NEEDS_REVIEW.
- Test classifier: `isSupportRequest: true` με ορισμένους κανόνες → η ροή
  ticket δεν επηρεάζεται από τα νέα πεδία.
- Test classifier: κενή λίστα κανόνων → συμπεριφορά και payload ταυτόσημα
  με πριν (regression guard της αβλαβούς μετάβασης).
- `pnpm test`, `pnpm typecheck`, `pnpm build` πράσινα (και `pnpm test:web`
  αν αγγίξεις το `packages/shared`).

## Μην κάνεις

- Μην εκτελέσεις τίποτα από την έκβαση — το `skippedRuleKey` απλώς ταξιδεύει
  στην απόφαση· ο καταναλωτής του είναι το T65.
- Μην προσθέσεις νέο `SkipReason` — ο λόγος μένει `NOT_SUPPORT_REQUEST`.
- Μην κάνεις τα νέα πεδία υποχρεωτικά στο base schema — με κενή λίστα το
  συμβόλαιο μένει απαράλλαχτο.
- Μην αλλάξεις τη σειρά ή τη δομή των υπαρχόντων άμυνων του prompt (nonce,
  escape, οριοθέτες).
