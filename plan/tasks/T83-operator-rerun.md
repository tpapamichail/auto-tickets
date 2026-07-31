# T83 — Rerun: φρέσκο πέρασμα από την pipeline, με φρέσκια κρίση

    Status: todo
    Phase: 16
    depends_on: T81
    blocks: T84, T85

## Στόχος

`POST /admin/messages/:zohoMessageId/actions/rerun` — ξαναβάζει ένα
`NEEDS_REVIEW` μήνυμα στην ουρά για πλήρες πέρασμα από την pipeline, με το
τρέχον snapshot ρυθμίσεων και **φρέσκια** κλήση στο μοντέλο.

## Το πρόβλημα που λύνει

Διάβασε **D33**, ενότητα «Το rerun παρακάμπτει ρητά το replay store». Τα δύο
σημεία που κάνουν ένα αφελές rerun **σιωπηλά no-op**:

1. Το llm stage διαβάζει το `classification_audit` ως replay store
   (`findLatestClassification`) και δεν ξαναρωτά το μοντέλο — με το `model`
   σκόπιμα **εκτός** φίλτρου. Χωρίς παράκαμψη, το rerun επιστρέφει την
   αποθηκευμένη απόφαση και ξανακαταλήγει στο ίδιο `NEEDS_REVIEW`.
2. Το BullMQ κάνει dedup στο `jobId` (`mail-<messageId>`) και τα completed
   jobs μένουν 24 ώρες (`removeOnComplete: {age: 86_400}`) — το `queue.add`
   με το ίδιο jobId **αγνοείται χωρίς σφάλμα**.

## Αρχεία

- `apps/api/src/admin/actions/rerun.executor.ts` (νέο, + spec)
- `apps/api/src/admin/actions/actions.module.ts` (**μόνο** η γραμμή provider)
- `apps/api/src/admin/actions/actions.service.ts` (αντικατάσταση του `501`)
- `apps/api/src/processing/stages/llm.stage.ts` (σεβασμός του flag)
- `apps/api/src/processing/pipeline.types.ts` ή όπου ζει ο τύπος του job
  payload (νέο προαιρετικό πεδίο `forceFreshClassification`)
- `apps/api/src/processing/triage.processor.ts` αν το payload περνά από εκεί
- `apps/api/test/admin-actions.e2e-spec.ts` (επέκταση)

**Μην αγγίξεις** `approve.executor.ts`, `dismiss.executor.ts`, `apps/web/`,
`act.stage.ts`, τους Zoho clients.

> Το T82 τρέχει παράλληλα μόνο σε ξεχωριστό worktree — μοιράζεστε τα
> `actions.module.ts` / `actions.service.ts`. Στο ίδιο working tree: σειριακά.

## Τι να κάνεις

### 1. Ο executor

1. Conditional μετάβαση του T81: `NEEDS_REVIEW → CLAIMED`, με ίχνος
   `action: 'RERUN'`. `409` αν το status άλλαξε στο μεταξύ.
2. `queue.add` με jobId `mail-<messageId>-rerun-<n>` όπου `n` το μήκος του
   `operatorActions[]` **μετά** το push — ντετερμινιστικό, μοναδικό ανά
   rerun, δεν συγκρούεται με το αρχικό jobId ούτε με προηγούμενα rerun.
3. Payload: ό,τι έχει το κανονικό triage job, συν
   `forceFreshClassification: true`.
4. Αν το `queue.add` αποτύχει, το status **γυρίζει** σε `NEEDS_REVIEW` και το
   σφάλμα γράφεται στο ίχνος — ποτέ μήνυμα παρατημένο `CLAIMED` από ενέργεια
   χειριστή (ο claim reaper θα το μάζευε, αλλά μετά από ώρα· εδώ ο χειριστής
   περιμένει απάντηση τώρα).

Κανένας guard λειτουργίας: το rerun επιτρέπεται σε κάθε σκαλί του D29 — δεν
γράφει τίποτα προς τα έξω το ίδιο· η pipeline θα εφαρμόσει ό,τι επιτρέπει το
τρέχον σκαλί, όπως για κάθε μήνυμα.

### 2. Το flag στο llm stage

Όταν το job φέρει `forceFreshClassification: true`, το llm stage **προσπερνά**
την ανάγνωση του replay store και καλεί το μοντέλο. Όλα τα υπόλοιπα
αναλλοίωτα: η νέα κρίση γράφεται στο `classification_audit` **δίπλα** στην
παλιά (append-only — τίποτα δεν σβήνεται, D30), με το τρέχον
`PROMPT_VERSION`/`settingsVersion`. Χωρίς το flag, η συμπεριφορά είναι
byte-for-byte η σημερινή — τα υπάρχοντα tests του llm stage μένουν πράσινα
αναλλοίωτα.

### 3. Τι γίνεται μετά είναι δουλειά της pipeline

Το rerun **δεν** προδικάζει έκβαση: το μήνυμα μπορεί να βγει `TICKETED`,
`SKIPPED` ή ξανά `NEEDS_REVIEW`. Ο rule engine τρέχει κανονικά (ένα thread
match προηγείται του LLM — σωστά: αν εν τω μεταξύ δημιουργήθηκε ticket για το
νήμα, το σωστό αποτέλεσμα είναι append). Το fetch-content ξανακατεβάζει το
σώμα — τίποτα δεν είναι αποθηκευμένο, όπως και στο πρώτο πέρασμα.

## Acceptance

- Test: rerun κάνει τη μετάβαση, γράφει ίχνος, και κάνει `queue.add` με το
  σωστό jobId και το flag στο payload.
- Test: δεύτερο rerun πριν ολοκληρωθεί το πρώτο → `409` (το status είναι
  `CLAIMED`), κανένα δεύτερο job.
- Test: rerun μετά από νέο `NEEDS_REVIEW` (δεύτερος κύκλος) παράγει
  **διαφορετικό** jobId από το πρώτο rerun.
- Test: αποτυχία του `queue.add` γυρίζει το status σε `NEEDS_REVIEW` και
  γράφει το σφάλμα στο ίχνος.
- Test (llm stage): με το flag, καμία ανάγνωση του replay store και μία κλήση
  μοντέλου· χωρίς το flag, η σημερινή συμπεριφορά αναλλοίωτη — τα υπάρχοντα
  specs του llm stage περνούν χωρίς τροποποίηση.
- Test: rerun επιτρέπεται και σε `shadowMode: true` (κανένας guard).
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην σβήσεις ή τροποποιήσεις εγγραφές του `classification_audit` — είναι
  append-only· η παράκαμψη είναι flag στο διάβασμα, όχι καθάρισμα δεδομένων.
- Μην πειράξεις watermark, claim reaper ή τη γενική dedup λογική της ουράς —
  το rerun jobId είναι η μόνη αλλαγή στο πεδίο αυτό.
- Μην κάνεις το flag ρύθμιση ή καθολική συμπεριφορά — ταξιδεύει μόνο μέσα στο
  payload του συγκεκριμένου job.
- Μην προσθέσεις rerun για status άλλα από `NEEDS_REVIEW` (D33 v1).
- Μην αγγίξεις τον `RuleEngineService` — το thread match **πρέπει** να τρέξει.
