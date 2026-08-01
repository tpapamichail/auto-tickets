# T87 — Replay lab: ουρά, corpus και κύκλος ζωής του run

    Status: done
    Phase: 17
    depends_on: T86
    blocks: T88, T89

## Στόχος

Το `ReplayService`: επιλογή corpus από το `classification_audit`, επίλυση του
candidate snapshot, προεπισκόπηση κόστους, δημιουργία run, και ο κύκλος ζωής
του μέσα από δική του BullMQ ουρά. Η κλήση του μοντέλου ανά μήνυμα είναι
δουλειά του T88 — εδώ ο executor είναι interface με stub.

## Το πρόβλημα που λύνει

Διάβασε **D34**, ενότητες «Πλήρης απομόνωση» και «Το κόστος είναι ορατό».
Δύο σκληροί κανόνες: το replay δεν ανταγωνίζεται ποτέ το ζωντανό triage
(δική του ουρά, concurrency 1), και κανένα run δεν ξεκινά χωρίς ο χειριστής
να έχει δει τι θα κοστίσει.

## Αρχεία

- `apps/api/src/queue/queue.constants.ts` (νέο queue name `replay`)
- `apps/api/src/queue/queue.module.ts` (εγγραφή της ουράς)
- `apps/api/src/replay/replay.module.ts` (νέο)
- `apps/api/src/replay/replay.service.ts` (νέο, + spec)
- `apps/api/src/replay/replay.processor.ts` (νέο, + spec — BullMQ worker)
- `apps/api/src/replay/replay-executor.token.ts` (νέο — DI token/interface·
  προσωρινό stub implementation μέσα στο module, το T88 το αντικαθιστά)
- `apps/api/src/persistence/repositories/classification-audit.repository.ts`
  (νέα read-only queries: corpus count/select — τίποτα άλλο)

**Μην αγγίξεις** `triage.processor.ts`, το triage queue, τους Zoho clients,
το `apps/web/`.

## Τι να κάνεις

### 1. Corpus και επιλεξιμότητα

Query στο `classification_audit` με τα φίλτρα του run (`from`/`to`,
`status`/`decisionPath` μέσω join στα `processed_messages` ή αποθηκευμένων
πεδίων του audit — διάλεξε ό,τι υπάρχει ήδη, μην προσθέσεις πεδία). Ανά
μήνυμα κρατιέται η **τελευταία** εγγραφή audit. Επιλέξιμη = μη κενό
`sentPrompt` (D30). Τα υπόλοιπα μετρώνται `ineligible` — εμφανίζονται, δεν
παραλείπονται σιωπηλά (D34).

`REPLAY_MAX_MESSAGES = 500` — **σταθερά στον κώδικα**, όχι ρύθμιση (D34, ίδια
λογική με τα κατώφλια του D25). `limit` αιτήματος πάνω από τη σταθερά →
ψαλιδίζεται στη σταθερά με ορατή σημείωση στο run, όχι σφάλμα.

### 2. Το candidate snapshot

Τρέχον snapshot ρυθμίσεων (D17) + overrides του αιτήματος, per-key — ό,τι δεν
στάλθηκε κρατά την τρέχουσα τιμή. Το **επιλυμένο** αποτέλεσμα γράφεται
ολόκληρο στο run document: το πείραμα πρέπει να διαβάζεται και σε έναν χρόνο,
όταν οι τρέχουσες ρυθμίσεις θα έχουν αλλάξει. Ποτέ `settingsSchema.partial()`
(D19).

### 3. Προεπισκόπηση

Μέθοδος `preview(filters, overrides)`: `matched`, `eligible`, `ineligible`,
εκτίμηση tokens = άθροισμα των αποθηκευμένων `usage.promptTokens` των
επιλέξιμων (+ σαφής σήμανση ότι είναι εκτίμηση — άλλο μοντέλο, άλλος
tokenizer). Καμία εγγραφή, καμία κλήση LLM.

### 4. Κύκλος ζωής

- `create()`: γράφει το run `PENDING` με το επιλυμένο config και τους
  μετρητές του preview, και κάνει `queue.add` στην ουρά `replay` με jobId
  `replay-<runId>` (dedup δωρεάν).
- Ο processor (concurrency **1**): μετάβαση `PENDING → RUNNING` (conditional
  — αν αποτύχει, το job τελειώνει αθόρυβα: κάποιος άλλος το πήρε), βρόχος στα
  επιλέξιμα audit records με κλήση του executor **ένα-ένα**, `$inc` μετρητών
  ανά αποτέλεσμα, στο τέλος `RUNNING → DONE`.
- Σφάλμα ανά μήνυμα: γράφεται `ReplayResult` με `error`, μετρητής `failed`,
  το run **συνεχίζει**. Σφάλμα του ίδιου του run (π.χ. η Mongo χάθηκε):
  `RUNNING → FAILED` με `error` — ποτέ run κολλημένο `RUNNING` σιωπηλά.
- Graceful shutdown: ο worker κλείνει όπως ο triage worker· run που κόπηκε
  στη μέση ξαναπιάνεται μόνο χειροκίνητα (νέο run) — όχι αυτόματο resume στη
  v1, γραμμένο ρητά.

## Acceptance

- Test: corpus query — τελευταία εγγραφή ανά μήνυμα, σωστά eligible/ineligible.
- Test: `limit` πάνω από τη σταθερά ψαλιδίζεται με σημείωση στο run.
- Test: το επιλυμένο config γράφεται πλήρες, και override μίας λίστας δεν
  σβήνει τις άλλες (per-key merge).
- Test: preview δεν γράφει τίποτα και δεν καλεί executor.
- Test: πλήρης κύκλος `PENDING → RUNNING → DONE` με stub executor, μετρητές
  σωστοί· σφάλμα ανά μήνυμα → `failed++`, το run ολοκληρώνεται· δεύτερο
  `RUNNING` απορρίπτεται.
- Test: το `queue.add` πάει στην ουρά `replay`, ποτέ στην `triage`.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην καλέσεις OpenRouter — executor interface + stub· η κλήση είναι το T88.
- Μην κάνεις τη σταθερά `REPLAY_MAX_MESSAGES` ρύθμιση.
- Μην γράψεις/τροποποιήσεις τίποτα σε `classification_audit`,
  `processed_messages`, `thread_ticket_map` — read-only, δομικά.
- Μην μοιραστείς τον worker ή το concurrency με το triage queue.
- Μην υλοποιήσεις cancel/resume — εκτός v1, ρητά (D34).
