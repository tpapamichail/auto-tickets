# T86 — Replay lab: σχήματα Mongo και shared τύποι

    Status: todo
    Phase: 17
    depends_on: —
    blocks: T87, T88, T89, T90, T91

## Στόχος

Οι δύο νέες collections του replay lab (`replay_runs`, `replay_results`), τα
repositories τους και οι shared τύποι του wire contract. Καμία εκτέλεση,
κανένα endpoint — μόνο το θεμέλιο πάνω στο οποίο πατούν τα T87–T90.

## Το πρόβλημα που λύνει

Διάβασε **D34** στο `plan/DECISIONS.md`. Περίληψη: το D30 αποθηκεύει το
`sentPrompt` αυτούσιο — άρα υπάρχει corpus πραγματικών εισόδων για offline
backtest νέου prompt/μοντέλου/κατωφλιών. Τα αποτελέσματα ζουν σε **δικές
τους** collections: το πείραμα δεν αφήνει δαχτυλιά στην παραγωγή.

## Αρχεία

- `packages/shared/src/replay.ts` (νέο)
- `packages/shared/src/index.ts` (re-export)
- `apps/api/src/persistence/schemas/replay-run.schema.ts` (νέο)
- `apps/api/src/persistence/schemas/replay-result.schema.ts` (νέο)
- `apps/api/src/persistence/repositories/replay-run.repository.ts` (νέο, + spec)
- `apps/api/src/persistence/repositories/replay-result.repository.ts` (νέο, + spec)
- `apps/api/src/persistence/persistence.module.ts` (εγγραφή)

**Μην αγγίξεις** κανένα υπάρχον σχήμα — ειδικά όχι το
`classification-audit.schema.ts` και το `processed-message.schema.ts`.

## Τι να κάνεις

### 1. Shared τύποι (`packages/shared/src/replay.ts`)

- `ReplayRunStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED'`.
- `ReplayCandidateConfig` — τα overrides του πειράματος: `model?`,
  `temperature?`, τα κατώφλια `llm*Threshold?`, οι τρεις λίστες (D20/D28/D31)
  `zohoDeskDepartments?`, `zohoMailSkippedRules?`, `zohoDeskPriorities?`.
  Ό,τι λείπει σημαίνει «η τρέχουσα τιμή» — ίδια σημασιολογία με το PUT
  settings (per-key, D19).
- `ReplayRun` — φίλτρα corpus (`from?`, `to?`, `status?`, `decisionPath?`,
  `limit`), το candidate config **όπως επιλύθηκε** (πλήρες snapshot τιμών που
  ίσχυσαν, όχι μόνο τα overrides), μετρητές (`matched`, `eligible`,
  `ineligible`, `processed`, `changed`, `failed`), `status`, `error?`,
  `promptVersion` και `settingsVersion` της στιγμής του run, timestamps.
- `ReplayResult` — αναφορά στο run και στο audit record (`auditId`,
  `zohoMessageId`), η **παλιά** απόφαση (όπως γράφτηκε τότε: πεδία της
  ταξινόμησης + το τελικό status/decisionPath), η **νέα** ταξινόμηση + το
  αποτέλεσμα του pure decide πάνω στα candidate κατώφλια, `changed: boolean`
  με λίστα `changedFields`, `usage` tokens, `error?` για μήνυμα που απέτυχε.
- DTOs των admin endpoints (create/list/detail/results) — θα τα καταναλώσει
  το T89· γράφονται εδώ ώστε το wire contract να είναι ένα κομμάτι.

### 2. Σχήματα Mongo

- Ευρετήρια: `replay_results` ανά `(runId, changed)` — η κύρια ανάγνωση είναι
  «τα diffs ενός run», σελιδοποιημένα· `replay_runs` ανά `createdAt` φθίνον.
- Το `replay_results` **δεν** έχει πεδίο κειμένου: ούτε `sentPrompt`, ούτε
  reasoning ολόκληρο αν είναι μεγάλο — κρατά το reasoning της νέας κρίσης
  (είναι μέρος της απόφασης) αλλά **ποτέ** αντίγραφο του prompt (D34: καμία
  τρίτη μόνιμη αποθήκη λογοκριμένου κειμένου).
- Χωρίς TTL — συνειδητά ίδια πολιτική με το audit· το run διαγράφεται μόνο
  ρητά (μελλοντική απόφαση, όχι εδώ).

### 3. Repositories

Ίδιο ύφος με τα υπάρχοντα: λεπτές μέθοδοι πάνω από Mongoose, χωρίς business
logic. Για το `replay_runs`: create, μεταβάσεις status με conditional update
(`PENDING → RUNNING → DONE/FAILED` — ένα run δεν τρέχει δύο φορές), αύξηση
μετρητών ατομικά (`$inc`). Για το `replay_results`: insert, σελιδοποιημένη
ανάγνωση ανά run με φίλτρο `changed`.

## Acceptance

- Tests των repositories με mongodb-memory-server: create, μεταβάσεις (και
  ότι `RUNNING → RUNNING` απορρίπτεται), `$inc` μετρητών, σελιδοποίηση με
  φίλτρο `changed`.
- Test ότι το `replay_results` schema απορρίπτει πεδίο `sentPrompt` (strict
  schema) — το «όχι τρίτο αντίγραφο» είναι ιδιότητα, όχι ευχή.
- `pnpm test`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην προσθέσεις queue, endpoints ή εκτέλεση — T87/T88/T89.
- Μην βάλεις το candidate config στο settings schema — **δεν** είναι ρύθμιση
  του συστήματος, είναι παράμετρος πειράματος· δεν περνά από το
  `SETTINGS_DEFINITION` και δεν εμφανίζεται στη φόρμα ρυθμίσεων.
- Μην αποθηκεύσεις κείμενο prompt σε καμία από τις δύο collections.
- Μην ορίσεις TTL ή καθάρισμα — εκτός scope, ρητά.
