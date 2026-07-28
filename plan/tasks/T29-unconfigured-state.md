# T29 — Κατάσταση `UNCONFIGURED`: το boot δεν κρασάρει πια

    Status: todo
    Phase: 8
    depends_on: T28
    blocks: T31

## Στόχος

Η εφαρμογή σηκώνεται **ακόμη κι όταν δεν είναι ρυθμισμένη** (D18). Οι έλεγχοι
που σήμερα κρασάρουν στο boot μετακινούνται στο readiness· ο poller και ο
worker μπαίνουν σε παύση αντί να πέσει η διεργασία.

## Αρχεία

- `src/config/readiness.service.ts` **(νέο)**
- `src/config/readiness.service.spec.ts` **(νέο)**
- `src/health/settings.health.ts` **(νέο)** — Terminus indicator
- `src/health/health.controller.ts`
- `src/health/health.module.ts`
- `src/classification/llm/openrouter.client.ts` (boot check → readiness)
- `src/zoho/mail/zoho-mail.client.ts` (boot check → readiness)
- `src/ingestion/poller.service.ts` (gate)
- `src/processing/triage.processor.ts` (gate)
- `src/metrics/metrics.service.ts` (νέο gauge)

## Τι να κάνεις

### 1. `ReadinessService` — ένα σημείο που ξέρει αν είμαστε ρυθμισμένοι

```ts
type ReadinessProblem = {
  code: 'MISSING_SETTING' | 'FOLDER_NOT_FOUND' | 'MODEL_UNSUPPORTED'
      | 'DEPARTMENT_NOT_IN_ORG';
  setting: string;
  detail: string;
};

check(): Promise<{ ready: boolean; problems: ReadinessProblem[] }>
isReady(): Promise<boolean>   // cached, φθηνό — το καλεί ο poller κάθε κύκλο
```

Τι ελέγχει, με αυτή τη σειρά — και **σταματά στην πρώτη ομάδα που αποτυγχάνει**,
ώστε να μη γίνονται κλήσεις προς το Zoho όταν λείπουν ακόμη IDs:

1. `settings.missingRequired()` → `MISSING_SETTING` ανά ρύθμιση.
2. Αν `zohoVerifyFoldersOnBoot`: τα τέσσερα folder IDs υπάρχουν στο
   `listFolders()` → `FOLDER_NOT_FOUND` (ό,τι έκανε το D15 στο boot).
3. Αν `openRouterVerifyModelOnBoot`: το μοντέλο έχει `structured_outputs` στα
   `supported_parameters` → `MODEL_UNSUPPORTED` (ό,τι έκανε το D10).

**Cache:** το αποτέλεσμα κρατιέται 30'' όπως το snapshot, και ακυρώνεται όταν
γράφονται ρυθμίσεις. Οι έλεγχοι 2 και 3 είναι δικτυακές κλήσεις — χωρίς cache
ο poller θα τις έκανε κάθε 90'' χωρίς λόγο.

**Το `check()` δεν πετά ποτέ.** Αποτυχία δικτύου προς το Zoho ή τον OpenRouter
γίνεται `problem`, όχι exception — αλλιώς το `/health/ready` θα επέστρεφε 500
αντί για διαγνώσιμο 503.

### 2. Οι δύο boot checks μετακομίζουν

Στα `openrouter.client.ts` και `zoho-mail.client.ts`, το `onModuleInit` που
πετά **αφαιρείται**. Η λογική του ελέγχου δεν σβήνεται — εξάγεται ως μέθοδος
που καλεί ο `ReadinessService` (και, στο T31, το validation πριν την
αποθήκευση). Ένας έλεγχος, τρεις καταναλωτές.

Πρόσεξε την κατεύθυνση των εξαρτήσεων: ο `ReadinessService` ζει στο `config/`
και καλεί τους clients. Αν αυτό δημιουργεί κύκλο, σπάσ' τον με
`forwardRef` — **μη** μετακινήσεις τον `ReadinessService` σε άλλο module,
γιατί το T31 τον χρειάζεται από το `admin/`.

### 3. Gates

**Poller:** στην αρχή κάθε κύκλου, `if (!(await readiness.isReady())) return`
με log σε επίπεδο `warn` **μία φορά** ανά μετάβαση κατάστασης — όχι κάθε 90''·
ένα gate που γεμίζει τα logs είναι gate που κανείς δεν διαβάζει. Καμία κλήση
προς το Zoho όσο το gate είναι κλειστό.

**Worker:** ο worker του BullMQ **δεν** σταματά — παραμένει συνδεδεμένος. Αν
δεν είμαστε ready, το job επιστρέφει στην ουρά με καθυστέρηση (delayed retry)
αντί να αποτύχει. Ένα μήνυμα που μπήκε στην ουρά πριν χαλάσει η ρύθμιση δεν
πρέπει να καταναλωθεί και να χαθεί: **τίποτα δεν πάει στα σκουπίδια.**

Και τα δύο gates αίρονται **μόνα τους** μόλις συμπληρωθούν οι ρυθμίσεις, χωρίς
restart. Αυτό είναι το βασικό acceptance του task.

### 4. Το `MissingSettingError` δεν πρέπει να φτάνει ποτέ στο runtime

Το T28 πρόσθεσε `requireSetting(snapshot, key)` και `MissingSettingError` στο
`src/config/settings.types.ts`. Σήμερα δεν πετούν ποτέ, γιατί το `validateEnv`
εξακολουθεί να απαιτεί τα required στο boot.

**Εσύ αφαιρείς αυτή την απαίτηση** — άρα από εδώ και πέρα το `requireSetting`
είναι το τελευταίο δίχτυ, όχι νεκρός κώδικας. Τα gates σου πρέπει να το
προλαβαίνουν παντού: αν ένα μονοπάτι φτάσει σε `requireSetting` και πετάξει,
είναι **δικό σου κενό**, όχι σωστή συμπεριφορά.

Πέρνα από κάθε call site (`zoho-mail.client`, `zoho-desk.client`,
`openrouter.client`, `act.stage`, `poller.service`) και βεβαιώσου ότι
προστατεύεται είτε από το readiness gate είτε από τον έλεγχο του worker.
Πρόσθεσε test που το κατοχυρώνει: με ελλιπείς ρυθμίσεις **κανένα**
`MissingSettingError` δεν διαφεύγει προς τα logs ή προς την ουρά.

### 5. Το `POLLER_ENABLED` παραμένει ξεχωριστό

Είναι επιλογή του χρήστη· το `UNCONFIGURED` είναι συνέπεια κατάστασης (D18).
Κράτα τα διακριτά στα logs και στις μετρικές — «ο διαχειριστής το έσβησε» και
«λείπει ρύθμιση» απαιτούν διαφορετική ενέργεια.

### 5. Health και metrics

- `GET /health` (liveness) — **αμετάβλητο**. Ένα αρύθμιστο instance είναι
  ζωντανό· ο orchestrator δεν πρέπει να το ανακυκλώνει σε βρόχο.
- `GET /health/ready` — νέος indicator `settings`. Σε πρόβλημα: `503` με τη
  λίστα των `problems` στο σώμα.
- Metrics: gauge `triage_settings_ready` (0/1) και counter
  `triage_settings_problems` με label `code`, ώστε να σηκώνεται alert.

## Acceptance

- Test: με ελλιπείς ρυθμίσεις η εφαρμογή **σηκώνεται** — `/health` δίνει 200,
  `/health/ready` δίνει 503 με τη λίστα των ελλείψεων.
- Test: με ελλιπείς ρυθμίσεις ο poller **δεν** κάνει καμία κλήση Zoho.
- Test: job που φτάνει σε αρύθμιστο instance ξαναμπαίνει στην ουρά, **δεν**
  αποτυγχάνει και δεν χάνεται.
- Test: μόλις συμπληρωθούν οι ρυθμίσεις, poller και worker ξεκινούν **χωρίς
  restart**.
- Test: `FOLDER_NOT_FOUND` και `MODEL_UNSUPPORTED` παράγονται στις ίδιες
  συνθήκες που πριν κρασάριζαν το boot — η κάλυψη των D10/D15 δεν χάθηκε.
- Test: αποτυχία δικτύου στον έλεγχο → `problem`, όχι exception.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην κάνεις το `/health` (liveness) να εξαρτάται από τις ρυθμίσεις.
- Μη σβήσεις τη λογική των ελέγχων D10/D15 — **μετακινείται**, δεν καταργείται.
- Μη σταματήσεις τον worker και μην αποτύχεις jobs σε κατάσταση
  `UNCONFIGURED`.
- Μη γράψεις endpoints ρυθμίσεων — είναι T31.
