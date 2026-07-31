# T81 — Θεμέλιο ενεργειών χειριστή + dismiss

    Status: todo
    Phase: 16
    depends_on: —
    blocks: T82, T83, T84, T85

## Στόχος

Το `NEEDS_REVIEW` αποκτά ενέργειες χειριστή (D33). Αυτό το task χτίζει το
θεμέλιο — shared τύποι, ίχνος `operatorActions[]`, μεταβάσεις status με
conditional update, controller με τα τρία routes — και υλοποιεί **πλήρως** τη
απλούστερη ενέργεια, το **dismiss**. Τα approve/rerun μένουν `501` και
υλοποιούνται στα T82/T83.

## Το πρόβλημα που λύνει

Διάβασε **D33** στο `plan/DECISIONS.md`. Περίληψη: το NEEDS_REVIEW είναι
σήμερα αδιέξοδο — ο χειριστής βλέπει την απόφαση αλλά κάνει τη διόρθωση με το
χέρι στο Zoho. Το D23 πρόβλεψε ρητά ότι οι ενέργειες θέλουν δική τους φάση με
δικές τους αποφάσεις idempotency· το D33 τις πήρε, αυτή η φάση τις υλοποιεί.

## Αρχεία

- `packages/shared/src/message.ts` (νέο `decisionPath: 'OPERATOR'`, τύποι
  `OperatorAction`, `OperatorActionType`)
- `packages/shared/src/admin.ts` (DTOs αιτημάτων/απαντήσεων των ενεργειών)
- `packages/shared/src/index.ts` αν χρειάζεται re-export
- `apps/api/src/persistence/schemas/processed-message.schema.ts`
  (`operatorActions[]`)
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  (conditional μετάβαση status + append ίχνους, σε **μία** ατομική πράξη)
- `apps/api/src/admin/actions/actions.controller.ts` (νέο)
- `apps/api/src/admin/actions/actions.service.ts` (νέο — μεταβάσεις, guards)
- `apps/api/src/admin/actions/dismiss.executor.ts` (νέο)
- `apps/api/src/admin/actions/actions.module.ts` (νέο — δηλώνει και τα
  interfaces/tokens που θα γεμίσουν τα T82/T83)
- `apps/api/src/admin/admin.module.ts` (import του νέου module)
- `apps/api/src/processing/stages/act.stage.ts` **μόνο** για την εξαγωγή της
  εφαρμογής έκβασης σε κοινό helper (δες παρακάτω) — καμία αλλαγή συμπεριφοράς
- Νέο κοινό helper έκβασης, π.χ.
  `apps/api/src/processing/disposition-applier.ts` (+ spec)
- Specs δίπλα σε κάθε νέο αρχείο· `apps/api/test/admin-actions.e2e-spec.ts`

**Μην αγγίξεις** `apps/api/src/processing/stages/llm.stage.ts`,
`apps/api/src/queue/`, `apps/web/` — είναι δουλειά των T83/T84.

## Τι να κάνεις

### 1. Shared τύποι

- `OperatorActionType = 'APPROVE' | 'DISMISS' | 'RERUN'`.
- `OperatorAction { action, at, params?, outcome, error? }` — ό,τι γράφεται
  στο ίχνος είναι και wire type, το UI θα το δείξει αυτούσιο (T84).
- Το union του `decisionPath` αποκτά `'OPERATOR'`. Έλεγξε κάθε σημείο που
  κάνει exhaustive switch πάνω του — ο compiler θα σου τα δείξει.

### 2. Η μετάβαση status είναι το κλείδωμα (D33)

Στο repository: μία μέθοδος που κάνει `findOneAndUpdate` με **προϋπόθεση**
`status: NEEDS_REVIEW` και ταυτόχρονα κάνει push το ίχνος στο
`operatorActions[]`. Επιστρέφει το έγγραφο ή `null` — το `null` γίνεται `409`
στο controller. Καμία ξεχωριστή ανάγνωση-πριν-γράψιμο: η ατομικότητα της
Mongo είναι το lock.

### 3. Ο controller και οι guards

- `POST /admin/messages/:zohoMessageId/actions/dismiss` — πλήρης.
- `POST .../actions/approve` και `POST .../actions/rerun` — δηλωμένα, `501`,
  με test που το κλειδώνει (ώστε τα T82/T83 να ξεκινήσουν από κόκκινο).
- Πίσω από τον υπάρχοντα `BearerGuard`, όπως όλα τα `/admin/*`.
- Guard λειτουργίας για το dismiss: `shadowMode: true` → `422` με ρητή αιτία
  στο body (D33 — ο guard ζει στο API, όχι στο UI). Το snapshot ρυθμίσεων
  διαβάζεται **μία φορά** στην αρχή της ενέργειας, όπως κάνει η pipeline (D17).

### 4. Ο κοινός helper έκβασης

Η εφαρμογή disposition (label πριν από move, markAsRead μόνο μετά από
επιτυχή move — D24) ζει σήμερα μέσα στο act stage. Εξάγαγέ την σε καθαρό
helper που παίρνει `(client, disposition, ids)` και καλείται και από το act
stage και από τον dismiss executor. **Refactor χωρίς αλλαγή συμπεριφοράς**:
τα υπάρχοντα tests του act stage πρέπει να μείνουν πράσινα χωρίς τροποποίηση
των assertions τους.

### 5. Ο dismiss executor

Με τη σειρά του D33: μετάβαση `NEEDS_REVIEW → SKIPPED` (με το conditional
update), μετά εφαρμογή της έκβασης των SKIPPED μέσω του helper. Αποτυχία της
έκβασης **δεν** αναιρεί το status (ίδιο συμβόλαιο με το finalize) — γράφεται
στο `outcome`/`error` του ίχνους. Χρησιμοποιείται η **γενική** έκβαση των
SKIPPED, όχι σημασιολογικό ταίριασμα κανόνα (D28 δεν εμπλέκεται — ο άνθρωπος
αποφάσισε ήδη).

## Acceptance

- Test ότι dismiss σε μήνυμα `NEEDS_REVIEW` το κάνει `SKIPPED`, εφαρμόζει την
  έκβαση, και γράφει ίχνος με `action: 'DISMISS'`.
- Test ότι δεύτερο dismiss (ή dismiss σε `TICKETED`/`SKIPPED`/`CLAIMED`)
  απαντά `409` και δεν καλεί κανέναν Zoho client.
- Test ότι `shadowMode: true` απαντά `422` με αιτία, χωρίς μετάβαση status.
- Test ότι αποτυχία της έκβασης αφήνει το status `SKIPPED` και γράφει το
  σφάλμα στο ίχνος.
- Test ότι approve/rerun απαντούν `501`.
- Tests του helper έκβασης: σειρά label→move, markAsRead μόνο μετά από
  επιτυχή move — και τα υπάρχοντα tests του act stage πράσινα **αναλλοίωτα**.
- E2E με mongodb-memory-server και mocked Zoho clients.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην υλοποιήσεις approve ή rerun — μόνο τα `501` κελύφη τους.
- Μην προσθέσεις `removeLabel` στον `ZohoMailClient` — ρητά απαγορευμένο από
  τα T49/T51· το dismiss μόνο **εφαρμόζει** έκβαση.
- Μην επιτρέψεις ενέργειες σε άλλα status πέρα από `NEEDS_REVIEW` (D33 v1).
- Μην βάλεις `if (shadowMode)` μέσα σε Zoho client — ο guard ζει στο
  `actions.service.ts`, ένα σημείο, όπως στο act stage.
- Μην προσθέσεις πεδίο «ποιος χειριστής» — δεν υπάρχει authentication (D22)·
  το D33 το αναβάλλει ρητά.
- Μην αλλάξεις τη συμπεριφορά του act stage — η εξαγωγή του helper είναι
  καθαρά μηχανική.
