# T98 — `decisionReason` + `decisionDetail`: persistence και wire

    Status: done
    Phase: 19
    depends_on: —
    blocks: T99, T100, T101

## Στόχος

Ο λόγος κάθε `SKIP` και κάθε `NEEDS_REVIEW` παύει να ζει μόνο στα logs και
γράφεται στο `processed_messages`, από όπου φεύγει και στο wire. Διάβασε
πρώτα το **D37** στο `plan/DECISIONS.md` — η αιτιολόγηση κάθε επιλογής είναι
εκεί, μαζί με το περιστατικό που την προκάλεσε.

Αυτό το task δεν αγγίζει φίλτρα (T99) ούτε UI (T100).

## Αρχεία

- `packages/shared/src/admin.ts` (δύο πεδία στο `ProcessedMessageListItem`,
  τύπος `DecisionReason`)
- `apps/api/src/persistence/schemas/processed-message.schema.ts`
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  (`StatusPatch`)
- `apps/api/src/processing/stages/finalize.stage.ts`
- `apps/api/src/admin/messages.controller.ts` (ο `toListItem`)
- τα αντίστοιχα `*.spec.ts`

**Μην αγγίξεις** `src/classification/`, `src/processing/stages/rule.stage.ts`,
τους ίδιους τους κανόνες, `apps/web/`, `settings.*`.

## Τι να κάνεις

### 1. Ο τύπος στο shared

Στο `packages/shared/src/admin.ts`, δίπλα στο `MessageDecisionSummary`:

```ts
/**
 * Ο λόγος της απόφασης όπως αποθηκεύεται (D37) — η ένωση των δύο closed enum
 * που ήδη ζουν στο `message.ts`. `null` σημαίνει είτε «δεν υπάρχει λόγος»
 * (ticket / append) είτε «μήνυμα από πριν το D37».
 */
export type DecisionReason = SkipReason | NeedsReviewReason;
```

και δύο πεδία στο `ProcessedMessageListItem` (άρα αυτόματα και στο
`ProcessedMessageDetail`, που το κάνει spread):

```ts
/** Ο κωδικός του λόγου (D37) — closed enum, πάνω του πατά το φίλτρο. */
readonly decisionReason: DecisionReason | null;
/** Κωδικός διάγνωσης· ποτέ περιεχόμενο email (D37). */
readonly decisionDetail: string | null;
```

### 2. Mongo schema

Δύο `@Prop({ type: String, required: false })` — **χωρίς default**, με το
σκεπτικό που ήδη τεκμηριώνει το `skippedRuleKey`: τα υπάρχοντα documents δεν
αποκτούν πεδίο και η απουσία διαβάζεται σωστά ως «άγνωστος λόγος».

Το `decisionReason` παίρνει `enum: [...SKIP_REASONS, ...NEEDS_REVIEW_REASONS,
null]` — ίδιο μοτίβο με το `decisionPath`. Το `decisionDetail` **δεν** παίρνει
enum (είναι ελεύθερος κωδικός).

### 3. `StatusPatch` και finalize

Πρόσθεσε `decisionReason?: DecisionReason | null` και
`decisionDetail?: string | null` στο `StatusPatch`, με σχόλιο στο μοτίβο του
`skippedRuleKey`.

Στο `finalize.stage.ts`, μέσα στο ίδιο `markStatus` όπου γράφονται σήμερα τα
`decision` και `skippedRuleKey`:

- `SKIP` ή `NEEDS_REVIEW` → `decision.reason`, και `decision.detail ?? null`.
- κάθε άλλο `kind` → ρητό `null` και στα δύο.

Ο λόγος διαβάζεται από το **ίδιο** `decision` που ήδη υπολογίζει το finalize
στη γραμμή 57 (δηλαδή το `wouldBe` σε shadow mode) — όχι από το
`outcome.decision`: σε shadow mode η αλήθεια είναι τι *θα* γινόταν.

### 4. Ο mapper του controller

Στον `toListItem` του `messages.controller.ts`, δύο πεδία με `?? null` — ίδιο
μοτίβο με το `skippedRuleKey`, ώστε τα ιστορικά documents να απαντούν `null`
και όχι `undefined` στο wire.

## Acceptance

- Test (finalize): `SKIP` με `reason: 'AUTO_SUBMITTED'`, `detail:
  'precedence'` → το `markStatus` δέχεται και τα δύο πεδία.
- Test (finalize): `NEEDS_REVIEW` με `reason: 'LOW_CONFIDENCE'` **χωρίς**
  `detail` → `decisionReason` γραμμένο, `decisionDetail: null`.
- Test (finalize): `CREATE_TICKET` → ρητό `null` και στα δύο πεδία.
- Test (finalize): σε shadow mode, ο λόγος που γράφεται είναι του `wouldBe`.
- Test (controller): document χωρίς τα πεδία (ιστορικό) → `null` και στα δύο
  στο wire, ποτέ `undefined`.
- Test (schema): άγνωστη τιμή `decisionReason` απορρίπτεται από το enum.
- **Test της εγγύησης του D37**: για κάθε κωδικό του `SKIP_REASONS` και του
  `NEEDS_REVIEW_REASONS` το πεδίο γράφεται ως έχει· και ένα test που
  κατοχυρώνει ότι το `decisionDetail` περνά αυτούσιο ό,τι δίνει η pipeline
  (η εγγύηση «ποτέ περιεχόμενο email» επιβάλλεται στην πηγή, εδώ
  τεκμηριώνεται ότι το πεδίο δεν φιλτράρει τίποτα).
- `pnpm test`, `pnpm test:web`, `pnpm typecheck`, `pnpm build` πράσινα
  (το shared αλλάζει — τρέχουν και τα δύο suites).

## Μην κάνεις

- Κανένα backfill, καμία migration (D37: η πληροφορία δεν υπάρχει).
- Μην αγγίξεις τον `Decision` τύπο ούτε τους κανόνες — το `reason`/`detail`
  υπάρχουν ήδη, απλώς δεν αποθηκεύονταν.
- Μην προσθέσεις φίλτρο ή index — T99.
- Μην αγγίξεις το `classification_audit` ούτε τα replay schemas.
