# T63 — Ρύθμιση `zohoMailSkippedRules` + κατώφλι ταιριάσματος

    Status: done
    Phase: 13
    depends_on: —
    blocks: T64, T65, T66

## Στόχος

Δύο νέες ρυθμίσεις που υλοποιούν το σκέλος «οι κανόνες είναι δεδομένα» του
D28:

- `zohoMailSkippedRules` — λίστα κανόνων τακτοποίησης των SKIPPED, με
  validation **μέσα στο zod** (όχι στο readiness).
- `llmSkippedRuleConfidenceThreshold` — το κατώφλι του ταιριάσματος
  (default `0.7`).

Δεν αγγίζει LLM (T64), pipeline/act (T65) ή UI (T66). Διάβασε πρώτα το D28
στο `plan/DECISIONS.md` — η αιτιολόγηση κάθε επιλογής είναι εκεί.

## Αρχεία

- `packages/shared/src/settings.ts` (τύπος `SkippedRule`, νέος control type,
  2 νέα `SettingKey`)
- `apps/api/src/config/settings.schema.ts`
- `apps/api/src/config/settings.schema.spec.ts`
- `apps/api/src/config/settings.types.spec.ts` (μόνο αν χρειαστεί για τα
  υπάρχοντα assertions πληρότητας κλειδιών)

**Μην αγγίξεις** `src/classification/`, `src/processing/`, `src/zoho/`,
`readiness.service.ts`, `settings.controller.ts`, `apps/web/`.

## Τι να κάνεις

### 1. Ο τύπος `SkippedRule` στο shared

Στο `packages/shared/src/settings.ts`, δίπλα στο `DepartmentMapping` (ίδιο
μοτίβο — δεδομένα του wire contract, τα διαβάζει και το UI):

```ts
/** Κανόνας τακτοποίησης SKIPPED μηνυμάτων (D28). */
export interface SkippedRule {
  key: string;
  label: string;
  description: string;
  disposition: Disposition;      // ο υπάρχων τύπος του D24
  folderId?: string;
  labelId?: string;
  markAsRead: boolean;
}
```

Νέος control type `'skipped-rule-list'` — πρόσθεσέ τον όπου ζει το
`'department-mapping-list'` (ίδια κατηγορία: λίστα αντικειμένων). Πρόσθεσε
τα δύο νέα κλειδιά στο `SettingKey` union και ό,τι άλλο απαιτούν τα
υπάρχοντα compile-time assertions (`Exact<...>` στο `settings.schema.ts`).

### 2. Το zod schema της λίστας

Στο `settings.schema.ts`, στο μοτίβο του `departmentMappingList()`:

- `key`: ίδιοι κανόνες με το department key — `DEPARTMENT_KEY_PATTERN`,
  max 32. Επιπλέον: **απορρίπτεται η τιμή `none`** — είναι δεσμευμένη τιμή
  του enum που βλέπει το μοντέλο (D28). Ελληνικό μήνυμα που το λέει ρητά.
- `label`: όπως του department (1–60).
- `description`: υποχρεωτική, 1–200 — πάνω της πατά το ταίριασμα του LLM,
  όπως η περιγραφή τμήματος στο D20.
- `disposition`: το υπάρχον `z.enum(DISPOSITIONS)`, **χωρίς default** μέσα
  στη γραμμή του κανόνα — ο κανόνας δηλώνει ρητά τι θέλει.
- `folderId` / `labelId`: optional strings.
- `markAsRead`: boolean με default `false`.
- **Semantic refine ανά κανόνα** (η καρδιά του validation, D28):
  `move`/`both` → `folderId` μη κενό (μετά από trim)· `label`/`both` →
  `labelId` μη κενό. Κενό/whitespace string μετρά ως απόν — ίδια σύμβαση με
  το `missingDispositionTargets`. Το μήνυμα σφάλματος ονομάζει το `key` του
  κανόνα και το πεδίο που λείπει.
- Λίστα: μοναδικά `key` (όπως τα τμήματα), max 20, default `[]`.

### 3. Τα δύο settings

```ts
zohoMailSkippedRules: {
  schema: skippedRuleList(),
  env: 'ZOHO_MAIL_SKIPPED_RULES',
  group: 'zohoMail',
  control: { type: 'skipped-rule-list' },
  label: 'Κανόνες τακτοποίησης όσων παραλείφθηκαν',
  help:
    'Σημασιολογικοί κανόνες για τα SKIPPED: το μοντέλο επιλέγει ποιος ' +
    'ταιριάζει και το μήνυμα παίρνει την έκβαση του κανόνα (φάκελο, ' +
    'ετικέτα, σήμανση ως διαβασμένο). Κενή λίστα σημαίνει ότι όλα τα ' +
    'SKIPPED ακολουθούν την προεπιλεγμένη έκβαση.',
  required: false,
  restartRequired: false,
},
```

και στο group `classification`, δίπλα στα υπάρχοντα κατώφλια:

```ts
llmSkippedRuleConfidenceThreshold: {
  ...confidenceThreshold(0.7),
  env: 'LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD',
  group: 'classification',
  label: 'Κατώφλι εμπιστοσύνης για το ταίριασμα κανόνα τακτοποίησης',
  help:
    'Κάτω από αυτό το μήνυμα μένει SKIP με την προεπιλεγμένη έκβαση — ' +
    'δεν πηγαίνει σε ανθρώπινο έλεγχο (D28).',
  required: false,
  restartRequired: false,
},
```

Το env parsing της λίστας: JSON, ίδιο μονοπάτι με το
`department-mapping-list` στο `coerceEnvValue` — άκυρο JSON επιστρέφεται
αυτούσιο και το απορρίπτει το zod (warning + default στο boot, D18).

## Acceptance

- Test: κενή/απούσα λίστα → `[]` default· το κατώφλι απόν → `0.7`.
- Test: έγκυρος κανόνας κάθε disposition περνά (move+folderId,
  label+labelId, both+και τα δύο, markAsRead και true και false).
- Test: `move` χωρίς folderId → απόρριψη με μήνυμα που ονομάζει key και
  πεδίο· ομοίως `label` χωρίς labelId· ομοίως `both` με ένα από τα δύο.
- Test: whitespace-only folderId μετρά ως απόν.
- Test: `key: 'none'` → απόρριψη με ρητό μήνυμα.
- Test: διπλό `key` → απόρριψη· 21 κανόνες → απόρριψη.
- Test: `markAsRead` απόν → `false`.
- Test: env `ZOHO_MAIL_SKIPPED_RULES` με έγκυρο JSON διαβάζεται· με άκυρο
  JSON παράγει issue (μοτίβο υπάρχοντος test για departments).
- Test: τα δύο νέα κλειδιά **δεν** μπαίνουν στο `REQUIRED_SETTINGS`.
- `pnpm test`, `pnpm test:web`, `pnpm typecheck`, `pnpm build` πράσινα
  (το shared αλλάζει — τρέχουν και τα δύο test suites).

## Μην κάνεις

- Μην προσθέσεις έλεγχο στο readiness ή στο PUT controller — το validation
  ζει **ολόκληρο** στο zod (D28), οπότε PUT και env καλύπτονται ήδη από το
  υπάρχον μονοπάτι validation.
- Μην αγγίξεις τα τρία `zohoMailSkipped*` settings του D24 — η προεπιλεγμένη
  έκβαση μένει ως έχει.
- Μην ορίσεις τίποτα για το LLM (enum, prompt) — T64.
- Μην κάνεις τη λίστα `required` — κενή λίστα είναι η κανονική αρχική
  κατάσταση.
