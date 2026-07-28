# T33 — Type-check και στα tests

    Status: done
    Phase: 8
    depends_on: T30
    blocks: T29, T31

## Το πρόβλημα

Τα spec αρχεία **δεν ελέγχονται τυπικά από πουθενά**:

- Το `pnpm build` τα εξαιρεί ρητά: `tsconfig.build.json` έχει
  `"exclude": [..., "**/*spec.ts"]`.
- Το ts-jest τρέχει με `isolatedModules: true` — transpile χωρίς type-check.

Συνέπεια: ένα test μπορεί να καλεί το API με λάθος υπογραφή, να περνά πράσινο,
και να μη δοκιμάζει τίποτα από αυτό που νομίζει ο συγγραφέας του. Ένα πράσινο
test που δεν type-check-άρει δεν είναι απόδειξη — και ολόκληρη η ροή TDD του
`CLAUDE.md` στηρίζεται στο ότι το πράσινο σημαίνει κάτι.

`npx tsc --noEmit` σήμερα βγάζει **44 σφάλματα**, όλα σε specs. Πριν τη Φάση 8
ήταν 13 — η φάση πρόσθεσε 31, τα 28 σε ένα αρχείο.

## Στόχος

Μηδέν type errors σε ολόκληρο το repo, και **φράγμα** που εμποδίζει την
επανεμφάνισή τους.

## Αρχεία

- `package.json` — νέο script
- `src/classification/rules/rule-engine.service.spec.ts` (28 σφάλματα)
- `src/zoho/mail/zoho-mail.client.spec.ts` (5)
- `src/processing/pipeline.types.spec.ts` (3)
- `src/processing/stages/{rule,normalize,llm,fetch-content}.stage.spec.ts` (1 έκαστο)
- `src/persistence/repositories/{settings,processed-message}.repository.spec.ts` (1 έκαστο)
- `src/classification/rules/rule-engine.fixtures.spec.ts` (1)
- `src/classification/llm/classifier.service.spec.ts` (1)

## Τι να κάνεις

### 1. Το φράγμα πρώτα

```json
"typecheck": "tsc --noEmit"
```

Τρέξ' το και δες τα 44 σφάλματα. **Αυτό είναι το κόκκινο σου** — εδώ δεν
γράφεις test, ο compiler είναι το test.

### 2. Διόρθωσε τα σφάλματα — τον κώδικα των tests, όχι τους τύπους

Ο κανόνας είναι απαράβατος: **μη χαλαρώσεις τον τύπο για να περάσει το test.**
Κάθε σφάλμα λέει κάτι αληθινό.

| Μοτίβο | Τι σημαίνει | Σωστή διόρθωση |
|---|---|---|
| `Property 'settings' is missing in type ... PipelineContext` | το test φτιάχνει context χωρίς το υποχρεωτικό πεδίο του T30 | πρόσθεσε πραγματικό snapshot στο fixture |
| `Expected 2 arguments, but got 1` | το test καλεί με την **παλιά** υπογραφή· δεν δοκιμάζει τον σημερινό κώδικα | πέρασε το snapshot |
| `'threadId' does not exist in type 'MailMessageSummary'` | το fixture δηλώνει πεδίο που το συμβόλαιο δεν έχει | βγάλ' το ή βάλ' το στο σωστό επίπεδο |
| `Conversion of type ... may be a mistake` (`as` σε partial mock) | το mock δεν καλύπτει το interface | συμπλήρωσε το mock ή τύλιξε σε `unknown` **μόνο** αν είναι όντως σκόπιμο partial |

**Καμία χρήση `@ts-ignore`, `@ts-expect-error` ή `any` για να «περάσει».**
Αν κάπου χρειάζεται πραγματικά χαλάρωση (π.χ. τα overloads του `nock` στο
`zoho-mail.client.spec.ts`, ή ο τύπος του filter στο
`settings.repository.spec.ts`), γράψε ρητό, στενό cast **με σχόλιο που εξηγεί
γιατί** — και ανάφερέ το στο report.

### 3. Ένα φτιάξιμο τη φορά

Μετά από κάθε αρχείο: `pnpm typecheck` **και** `pnpm test` για το ίδιο spec.
Αν μια διόρθωση κάνει ένα test να αποτύχει, **αυτό είναι εύρημα, όχι εμπόδιο**:
σημαίνει ότι το test περνούσε ενώ καλούσε λάθος το API. Διόρθωσε το test ώστε
να δοκιμάζει το πραγματικό συμβόλαιο, και **ανάφερέ το ρητά** — είναι το
ενδιαφέρον αποτέλεσμα αυτού του task.

### 4. Το `rule-engine.service.spec.ts`

Έχει 28 από τα 44. Τα περισσότερα είναι το ίδιο πράγμα: contexts χωρίς
`settings` και κλήσεις `evaluate(ctx)` αντί `evaluate(ctx, settings)`.
Πιθανότατα λύνεται με ένα helper fixture (`makeContext(overrides)`) που
επιστρέφει σωστά τυπωμένο `PipelineContext` — δες αν τα άλλα specs έχουν ήδη
τέτοιο και ακολούθησέ το.

## Acceptance

- `pnpm typecheck` → **μηδέν σφάλματα**.
- `pnpm test`, `pnpm test:e2e`, `pnpm lint`, `pnpm build` πράσινα.
- Καμία νέα χρήση `any` / `@ts-ignore` / `@ts-expect-error`· κάθε cast που
  έμεινε έχει σχόλιο που το δικαιολογεί.
- Ο αριθμός των tests **δεν μειώνεται**.

## Μην κάνεις

- Μη σβήσεις test για να εξαφανιστεί σφάλμα τύπου.
- Μη χαλαρώσεις τύπους production κώδικα για να βολέψεις test.
- Μην αλλάξεις το `isolatedModules` — η ταχύτητα του ts-jest είναι επιθυμητή·
  το `pnpm typecheck` είναι το σωστό σημείο ελέγχου, όχι το test run.
- Μην αγγίξεις production κώδικα εκτός αν ένα σφάλμα αποκαλύπτει πραγματικό
  bug — και τότε ανάφερέ το χωριστά.
