# T92 — Replay lab: ο reaper των κολλημένων run

    Status: todo
    Phase: 18
    depends_on: T87, T89
    blocks: T93

## Στόχος

Ένα run που δεν δείχνει πρόοδο κλείνει μόνο του σε `FAILED` με ρητή αιτία,
αντί να παγώνει το replay lab μέχρι να ανοίξει κάποιος `mongosh`. Ο processor
σταματά όταν το run που εκτελεί δεν είναι πια `RUNNING`.

## Το πρόβλημα που λύνει

Διάβασε **D35** στο `plan/DECISIONS.md` (και το «Γνωστό όριο» στο τέλος του
D34, που το D35 αναθεωρεί). Περίληψη: επειδή το `POST /admin/replay` απαντά
`409` όσο υπάρχει run σε `PENDING`/`RUNNING` (T89), ένα run που κόπηκε σε
σκληρό τερματισμό δεν χάνει μόνο τον εαυτό του — μπλοκάρει **κάθε επόμενο
πείραμα**, για πάντα.

Ο reaper **δεν** είναι cancel ούτε resume: το D34 τα κρατά ρητά εκτός και
μένουν εκτός. Είναι λήξη προθεσμίας — ένα run χωρίς πρόοδο θεωρείται νεκρό.

## Αρχεία

- `apps/api/src/replay/replay-reaper.service.ts` (νέο, + spec)
- `apps/api/src/replay/replay.module.ts` (εγγραφή του provider)
- `apps/api/src/replay/replay.processor.ts` (+ spec — **μόνο** ο έλεγχος
  εγκατάλειψης μέσα στον βρόχο· καμία άλλη αλλαγή συμπεριφοράς)
- `apps/api/src/persistence/repositories/replay-run.repository.ts` (+ spec —
  query εύρεσης stale run και η μετάβαση που τα κλείνει)

**Μην αγγίξεις** τον `ClaimReaperService` του ingestion, το triage queue, τον
`ReplayExecutorService`, το `apps/web/`, το `packages/shared/`.

## Τι να κάνεις

### 1. Το heartbeat υπάρχει ήδη — μην προσθέσεις πεδίο

Το `replay_runs` έχει `timestamps: true` και ο processor κάνει `$inc`
μετρητών ανά μήνυμα, άρα το `updatedAt` προχωρά όσο προχωρά το run.
**Επιβεβαίωσέ το με test** (ότι το `incrementCounters` όντως ανεβάζει το
`updatedAt` — το Mongoose εφαρμόζει timestamps στα `updateOne`, αλλά αυτό
είναι η υπόθεση πάνω στην οποία στέκεται όλο το task) και μετά πάτα πάνω του.
Κανένα νέο πεδίο `lastHeartbeatAt`.

### 2. Δύο καταστάσεις, δύο σκεπτικά

- `RUNNING` με `updatedAt` παλαιότερο του κατωφλιού → ο worker πέθανε στη μέση.
- `PENDING` με `updatedAt` παλαιότερο του κατωφλιού → το job δεν ξεκίνησε ποτέ
  (χάθηκε από το Redis: flush, καθαρισμένη ουρά, χαμένο connection).

Και τα δύο κλείνουν σε `FAILED` με **διακριτή** αιτία στο `error`, στα
ελληνικά, ώστε η σελίδα του run (T90, δείχνει ήδη το `error` πλήρες) να λέει
τι συνέβη χωρίς να χρειάζεται logs.

Κατώφλι: **σταθερά στον κώδικα** (D35, ίδια λογική με το `REPLAY_MAX_MESSAGES`
του D34), όχι ρύθμιση, όχι env. Διάλεξε τιμή που είναι άνετο πολλαπλάσιο του
χειρότερου ρεαλιστικού διαστήματος **χωρίς πρόοδο** — δηλαδή HTTP timeout του
OpenRouter client επί τις προσπάθειές του, όχι διάρκεια ολόκληρου του run — και
γράψε τον υπολογισμό σε σχόλιο. Αν τα δύο κατώφλια (`RUNNING`/`PENDING`)
βγαίνουν διαφορετικά, δύο σταθερές.

### 3. Ο reaper

Στο μοτίβο του `claim-reaper.service.ts` (`@Cron`, D9) — διάβασέ τον πρώτα.
Η μετάβαση γίνεται με **conditional update** (`RUNNING → FAILED` μόνο αν είναι
ακόμη `RUNNING`), οπότε δεν χρειάζεται lock και δεν μπορεί να πατήσει πάνω σε
ζωντανή μετάβαση του processor. Λογγάρει `warn` ανά run που θέρισε, με το id
και το πόση ώρα ήταν χωρίς πρόοδο.

### 4. Ο processor σέβεται τον reaper

Νέα κατάσταση που πρέπει να χειριστείς ρητά (D35): αν ο reaper κλείσει ένα run
ενώ ο worker του **ζει ακόμη** (αργούσε, δεν είχε πεθάνει), ο worker θα
συνέχιζε να γράφει `replay_results` και μετρητές σε νεκρό run, και το τελικό
`markDone` θα αποτύγχανε σιωπηλά.

Ο βρόχος του processor ελέγχει την κατάσταση του run και **σταματά** όταν δεν
είναι πια `RUNNING` — με ορατό `warn`, ποτέ σιωπηλά. Ο έλεγχος δεν χρειάζεται
να γίνεται σε κάθε επανάληψη αν αυτό κοστίζει ανάγνωση ανά μήνυμα· διάλεξε
συχνότητα και **τεκμηρίωσε την επιλογή**.

## Acceptance

- Test: το `incrementCounters` ανεβάζει το `updatedAt` (η υπόθεση του
  heartbeat, κατοχυρωμένη).
- Test: `RUNNING` πέρα από το κατώφλι → `FAILED` με τη σωστή αιτία· `RUNNING`
  **μέσα** στο κατώφλι δεν αγγίζεται.
- Test: `PENDING` πέρα από το κατώφλι → `FAILED` με τη δική του αιτία.
- Test: `DONE`/`FAILED` run δεν αγγίζονται ποτέ.
- Test: μετά τον θερισμό, το `POST /admin/replay` ξαναδουλεύει (δεν υπάρχει
  ενεργό run) — η απόδειξη ότι το D35 λύνει αυτό που υπόσχεται.
- Test: ο processor σταματά όταν το run δεν είναι πια `RUNNING`, χωρίς να
  γράψει άλλο αποτέλεσμα, με ορατό log.
- Test: ο reaper δεν αγγίζει `processed_messages` — είναι άλλος reaper (D9),
  τα δύο δεν μπερδεύονται.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην υλοποιήσεις cancel χειριστή ή resume — ρητά εκτός (D34, το D35 δεν το
  αλλάζει αυτό).
- Μην κάνεις το κατώφλι ρύθμιση ή env μεταβλητή.
- Μην προσθέσεις πεδίο heartbeat στο schema ή στο wire contract — το
  `updatedAt` αρκεί.
- Μην αγγίξεις το `packages/shared/` ή το `apps/web/`: το `FAILED` από reaper
  δείχνεται με τον υπάρχοντα μηχανισμό του `error` (D35).
- Μην επεκτείνεις τον υπάρχοντα `ClaimReaperService` — άλλο domain, άλλη
  collection, άλλο κατώφλι.
