# T89 — Replay lab: το admin API

    Status: done
    Phase: 17
    depends_on: T87
    blocks: T90, T91

## Στόχος

Τα endpoints του replay lab: προεπισκόπηση, δημιουργία run, λίστα, λεπτομέρεια
με σελιδοποιημένα αποτελέσματα. Λεπτό στρώμα HTTP πάνω από το `ReplayService`
του T87 — validation εδώ, λογική εκεί.

## Το πρόβλημα που λύνει

Διάβασε **D34**, ενότητα «Το κόστος είναι ορατό πριν ξεκινήσει». Κανένα run
χωρίς προηγούμενο preview στο UI, και κανένα candidate config που δεν θα
περνούσε το PUT settings δεν γίνεται δεκτό — με πρώτο τον έλεγχο
`structured_outputs` του μοντέλου (D10): 500 zod failures με χρέωση είναι
αποτέλεσμα που ξέρουμε ήδη.

## Αρχεία

- `apps/api/src/admin/replay.controller.ts` (νέο, + spec)
- `apps/api/src/admin/admin.module.ts` (εγγραφή — import του ReplayModule)
- `apps/api/src/admin/dto/` (ό,τι validation DTO χρειαστεί, πάνω στους
  shared τύπους του T86)
- `apps/api/test/replay.e2e-spec.ts` (νέο)

**Μην αγγίξεις** τον `ReplayService` πέρα από το να τον καλέσεις, το
`apps/web/`, το `replay-executor`.

> Τρέχει παράλληλα με το T88 — κανένα κοινό αρχείο: το T88 δουλεύει στο
> `apps/api/src/replay/`, εσύ στο `apps/api/src/admin/`.

## Τι να κάνεις

### 1. Endpoints, πίσω από τον υπάρχοντα `BearerGuard`

```
POST /admin/replay/preview   { filters, overrides } → matched/eligible/ineligible/tokenEstimate
POST /admin/replay           { filters, overrides } → το run (PENDING)
GET  /admin/replay           λίστα runs, φθίνουσα, σελιδοποιημένη
GET  /admin/replay/:id       το run με τους μετρητές του
GET  /admin/replay/:id/results   σελιδοποιημένα, φίλτρο ?changed=true|false|all
```

Σελιδοποίηση server-side όπως στο `GET /admin/messages` (D23) — ποτέ «φέρε
τα όλα».

### 2. Validation του candidate config

Per-key, μόνο για ό,τι στάλθηκε (D19 — ποτέ `.partial()`):

- Κάθε override περνά το zod schema του αντίστοιχου setting από το
  `SETTINGS_DEFINITION` — ίδιοι κανόνες, ίδια ελληνικά μηνύματα με το PUT
  settings. Μην ξαναγράψεις κανόνες: κάλεσε ό,τι καλεί το PUT.
- `model` override: έλεγχος `structured_outputs` στο `GET /api/v1/models`
  (ίδιος έλεγχος με το PUT settings / boot check του D10). Μοντέλο χωρίς
  structured outputs → `422` με ρητή αιτία. `unreachable` → warn και το run
  προχωρά (D19: μπλοκάρει μόνο το βέβαιο «όχι»).
- `temperature`: αριθμός στο εύρος που δέχεται το OpenRouter (0–2), με το 0
  ως σημείο αναφοράς στο μήνυμα βοήθειας (D27).
- Άγνωστο κλειδί override → `422` — το πείραμα δεν δέχεται ρυθμίσεις που το
  σύστημα δεν έχει.

### 3. Σημασιολογία σφαλμάτων

- `POST /admin/replay` όταν υπάρχει ήδη run `PENDING`/`RUNNING` → `409` με το
  id του ενεργού run. Ένα πείραμα τη φορά — το concurrency 1 της ουράς
  γίνεται και συμβόλαιο του API, αλλιώς τα runs στοιβάζονται σιωπηλά.
- `eligible: 0` στο create → `422` («κανένα αναπαράξιμο μήνυμα στα φίλτρα»),
  όχι κενό run που ολοκληρώνεται αμέσως ως επιτυχία.
- `GET /admin/replay/:id` σε άγνωστο id → `404`.

## Acceptance

- E2E: preview → create → ο (stubbed ή πραγματικός του T87 με stub executor)
  κύκλος γράφει μετρητές → λίστα και λεπτομέρεια τα δείχνουν → results με
  φίλτρο `changed`.
- Test: override που θα απορριπτόταν από το PUT settings απορρίπτεται εδώ με
  το ίδιο μήνυμα.
- Test: μοντέλο χωρίς `structured_outputs` → `422`· discovery `unreachable`
  → warn, το run δημιουργείται.
- Test: δεύτερο create με ενεργό run → `409` με το id.
- Test: `eligible: 0` → `422`, κανένα run.
- Όλα με mocked εξωτερικά (nock για το models endpoint) — καμία δικτυακή
  κλήση.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην βάλεις business logic στον controller — ό,τι δεν είναι
  validation/mapping ανήκει στον `ReplayService`.
- Μην επιστρέψεις το `sentPrompt` από τα results endpoints — το UI που θέλει
  να το δει έχει ήδη το audit view του μηνύματος (T73)· εδώ μόνο το
  `auditId`/`zohoMessageId` για το link.
- Μην προσθέσεις DELETE — η διαγραφή runs είναι μελλοντική απόφαση (T86).
- Μην χαλαρώσεις τον `BearerGuard` ή προσθέσεις δεύτερο auth μηχανισμό.
