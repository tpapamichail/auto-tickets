# auto-sales — Zoho Mail → Zoho Desk AI Triage

Το service σαρώνει τα εισερχόμενα ενός λογαριασμού **Zoho Mail**, κανονικοποιεί
και αποχαρακτηρίζει (redact) το περιεχόμενο κάθε email, το περνά από έναν
αρνητικό rule engine και —αν επιβιώσει— από ένα **LLM μέσω OpenRouter**.
Ανάλογα με την κρίση, δημιουργεί ticket στο **Zoho Desk**, το προσαρτά σε
υπάρχον ticket του ίδιου thread, το στέλνει για ανθρώπινη ματιά, ή το
απορρίπτει ως θόρυβο. Καμία ενέργεια δεν είναι σιωπηλή: κάθε μήνυμα καταλήγει
με ρητό status στη Mongo.

## Η ασυμμετρία κόστους — γιατί «σε αμφιβολία, `NEEDS_REVIEW`»

Τα δύο λάθη που μπορεί να κάνει το σύστημα **δεν κοστίζουν το ίδιο**:

| Λάθος | Τι σημαίνει | Κόστος |
|---|---|---|
| **False negative** — χαμένο αίτημα | Πραγματικό αίτημα πελάτη απορρίφθηκε σιωπηλά | Χαμένος πελάτης. Κανείς δεν το μαθαίνει ποτέ. |
| **False positive** — περιττό ticket | Θόρυβος έγινε ticket ή πήγε για review | Λίγα δευτερόλεπτα ενός agent. |

Η ασυμμετρία είναι τάξεων μεγέθους, και ολόκληρη η σχεδίαση την ακολουθεί:

- Κάθε αμφιβολία, σφάλμα, timeout, schema-miss ή ανοιχτό circuit breaker
  καταλήγει σε **`NEEDS_REVIEW`**, ποτέ σε σιωπηλή απόρριψη.
- Ο rule engine είναι **καθαρά αρνητικός** (D5): μόνο απορρίπτει θόρυβο και
  ταιριάζει threads. **Κανένα ticket δεν δημιουργείται χωρίς κρίση LLM.**
  Το τίμημα —το LLM γίνεται single point of failure— καλύπτεται από circuit
  breaker που οδηγεί σε `NEEDS_REVIEW`, όχι σε απόρριψη.
- Το claim γίνεται **πριν** το enqueue, και ένας reaper ξανα-ενθέτει ό,τι
  έμεινε κολλημένο (D9).
- Το `finalize` γράφει **πρώτα** στη Mongo και **μετά** μετακινεί το email.
  Η Mongo είναι η πηγή αλήθειας, όχι ο φάκελος· αποτυχία μετακίνησης δεν
  αλλάζει ποτέ το status.
- Τα failed jobs του BullMQ **δεν διαγράφονται ποτέ** (`removeOnFail: false`).

## Ροή της pipeline

```mermaid
flowchart TD
  POLL["Poller (κάθε POLL_INTERVAL_SECONDS)<br/>messages/view + watermark με overlap"]
  CLAIM{"claim: insertOne status CLAIMED<br/>unique index στο zohoMessageId"}
  DUP["ήδη γνωστό — τέλος"]
  QUEUE["BullMQ 'triage'<br/>jobId = zohoMessageId"]
  REAP["Claim reaper (κάθε 5')<br/>ξανα-ενθέτει stale CLAIMED"]
  WORK["Worker — QUEUE_CONCURRENCY"]
  FETCH["fetchContent<br/>/content + /originalmessage για headers"]
  NORM["normalize<br/>html to text, quotes, signature, MAX_CONTENT_CHARS"]
  RED["redact<br/>κωδικοί, IBAN, κάρτες, ΑΦΜ"]
  RULE{"rule engine"}
  LLM{"LLM classifier<br/>OpenRouter, json_schema strict"}
  SKIP["SKIP"]
  APP["APPEND_TO_TICKET"]
  CT["CREATE_TICKET"]
  NR["NEEDS_REVIEW"]
  ACT["act stage<br/>ΤΟ ΜΟΝΑΔΙΚΟ σημείο ελέγχου του SHADOW_MODE"]
  FIN["finalize<br/>1. Mongo status  2. μετακίνηση φακέλου"]

  POLL --> CLAIM
  CLAIM -->|duplicate key| DUP
  CLAIM -->|νέο| QUEUE
  REAP -.-> QUEUE
  QUEUE --> WORK --> FETCH --> NORM --> RED --> RULE
  RULE -->|"κανόνας 1 auto-submitted<br/>κανόνας 2 drop sender<br/>κανόνας 4 blocked domain"| SKIP
  RULE -->|"κανόνας 3: thread στο thread_ticket_map"| APP
  RULE -->|"κανένας κανόνας δεν ταίριαξε"| LLM
  LLM -->|"isSupportRequest και confidence πάνω από το threshold"| CT
  LLM -->|"isSupportRequest false με confidence πάνω από το threshold"| SKIP
  LLM -->|"χαμηλό confidence, timeout, schema-miss,<br/>ανοιχτό circuit breaker"| NR
  SKIP --> ACT
  APP --> ACT
  CT --> ACT
  NR --> ACT
  ACT --> FIN
```

Μετά το `finalize`: `NEEDS_REVIEW` → φάκελος **Review**, `SKIP` → φάκελος
**Skipped**, ό,τι έγινε ticket (`CREATE_TICKET`/`APPEND_TO_TICKET`) → φάκελος
**Ticketed**. Κάθε μήνυμα καταλήγει σε φάκελο — το inbox αδειάζει (D16).

## Προαπαιτούμενα

| Εργαλείο | Έκδοση | Σχόλιο |
|---|---|---|
| Node.js | **22.x** (δοκιμασμένο σε 22.17.1) | χρειάζεται native `fetch` και `AbortSignal.timeout` |
| pnpm | **10.x** (δοκιμασμένο σε 10.16.0) | |
| MongoDB | 8.x | χωρίς auth τοπικά, στο `27017` |
| Redis | 7.x | στο **`6380`** τοπικά (δες παρακάτω), `maxmemory-policy noeviction` |
| Λογαριασμός Zoho | — | ένας Self Client με πρόσβαση σε Mail + Desk |
| Λογαριασμός OpenRouter | — | API key και μοντέλο με `structured_outputs` |

Το `docker-compose.yml` σηκώνει Mongo και Redis τοπικά, **μόνο σε loopback**.
Το Redis ακούει στο **6380** και όχι στο κλασικό 6379 (η θύρα ήταν πιασμένη
από άλλο container στο μηχάνημα ανάπτυξης) — γι' αυτό το `REDIS_PORT` έχει
default `6380` και στο env schema.

> Το `docker-compose.yml` υπάρχει **μόνο** για τις τοπικές εξαρτήσεις.
> Deployment σε Docker/K8s είναι ρητά non-goal — δες
> [`docs/RUNBOOK.md`](docs/RUNBOOK.md#τι-δεν-κάνει-το-service).

## Setup βήμα-βήμα

### 1. Εξαρτήσεις και αρχείο env

```bash
pnpm install
cp apps/api/.env.example apps/api/.env
```

### 2. Τοπικά Mongo και Redis

Το `docker-compose.yml` απαιτεί το `REDIS_PASSWORD` να είναι **συμπληρωμένο**
στο `.env` (αλλιώς αρνείται να ξεκινήσει):

```bash
# βάλε τιμή στο REDIS_PASSWORD του .env, π.χ.
openssl rand -hex 16

docker compose up -d
docker compose ps        # και τα δύο πρέπει να είναι "healthy"
```

### 3. Κλειδί κρυπτογράφησης

Τα access tokens του Zoho αποθηκεύονται στη Mongo κρυπτογραφημένα (AES-256-GCM):

```bash
openssl rand -hex 32     # → TOKEN_ENCRYPTION_KEY (ακριβώς 64 hex χαρακτήρες)
openssl rand -hex 24     # → ADMIN_BEARER_TOKEN (ελάχιστο 16 χαρακτήρες)
```

### 4. Zoho OAuth — **ένας** Self Client, **δύο** refresh tokens

Το Zoho επιτρέπει **έναν** Self Client ανά λογαριασμό, άρα **ένα** ζεύγος
`client_id` / `client_secret`. Από τον ίδιο client κάνεις **δύο ξεχωριστά
*Generate Code***, ένα ανά service — mixed-service scopes σε ένα code είναι
προβληματικά στο Zoho, και ο διαχωρισμός επιτρέπει ανάκληση του ενός χωρίς
να πέσει το άλλο (D2).

1. Στο [Zoho API Console](https://api-console.zoho.com/) → **Self Client** →
   πάρε `Client ID` και `Client Secret` → γράψ' τα στο `.env`
   (`ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`).

2. **Generate Code #1 — Mail.** Scope:

   ```
   ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.folders.CREATE,ZohoMail.messages.READ,ZohoMail.messages.UPDATE
   ```

   > Το `folders.CREATE` χρειάζεται **μόνο** για το βήμα 6
   > (`--create-folders`). Το ίδιο το app δεν δημιουργεί ποτέ φακέλους (D15).

3. **Generate Code #2 — Desk.** Scope:

   ```
   Desk.basic.READ,Desk.search.READ,Desk.tickets.READ,Desk.tickets.CREATE,Desk.tickets.UPDATE,Desk.contacts.READ,Desk.contacts.CREATE
   ```

4. **Παγίδα:** το *Generate Code* δίνει **authorization code**, όχι refresh
   token. Έχουν την ίδια μορφή (`1000.xxx.yyy`), αλλά το code είναι **μιας
   χρήσης** και λήγει σε λίγα λεπτά. Αν μπει αυτούσιο στο `.env`, κάθε refresh
   αποτυγχάνει με `invalid_code`. Ανταλλαγή, αμέσως μετά το Generate:

   ```bash
   pnpm zoho:discover --exchange-code <code> --service MAIL
   pnpm zoho:discover --exchange-code <code> --service DESK
   ```

   Τα δύο refresh tokens πάνε στα `ZOHO_MAIL_REFRESH_TOKEN` και
   `ZOHO_DESK_REFRESH_TOKEN`. Ο refresh token του Zoho **δεν λήγει και δεν
   κάνει rotation** — μένει στο env, δεν αποθηκεύεται ποτέ στη Mongo.

### 5. Ανακάλυψη IDs

```bash
pnpm zoho:discover
```

Το script τυπώνει έτοιμες γραμμές `.env` για `ZOHO_MAIL_ACCOUNT_ID`,
`ZOHO_MAIL_INBOX_FOLDER_ID`, `ZOHO_DESK_ORG_ID`,
`ZOHO_DESK_DEFAULT_DEPARTMENT_ID`, και γράφει snapshot στο `.zoho-discovery/`.
Δεν τυπώνει και δεν αποθηκεύει ποτέ tokens.

Αν το `.env` έχει ήδη `ZOHO_DESK_ORG_ID`, το Desk ρωτά **μόνο** αυτό το org.
Χωρίς αυτό (ή με `--all-orgs`) σαρώνει όλα τα orgs του λογαριασμού, οπότε είναι
αναμενόμενο να δεις `403 OAUTH_ORG_MISMATCH` σε όσα δεν καλύπτει το token.

Χρήσιμα flags:

```bash
pnpm zoho:discover --folder support        # ψάχνει μέσα στους ~227 φακέλους
pnpm zoho:discover --org <orgId>           # συγκεκριμένο Desk organization
pnpm zoho:discover --all-orgs              # σάρωση όλων, αγνοεί το env
pnpm zoho:discover --env-file apps/api/.env.production
node scripts/zoho-discover.mjs --diff <παλιό.json> <νέο.json>
```

### 6. Δημιουργία των φακέλων εργασίας

Ο λογαριασμός δεν έχει `Review`/`Ticketed`/`Skipped`. Τους δημιουργεί **το
script**, idempotent (D15, D16):

```bash
pnpm zoho:discover --create-folders
```

Μετά, βάλε τα `folderId` που τυπώθηκαν στα `ZOHO_MAIL_REVIEW_FOLDER_ID`,
`ZOHO_MAIL_TICKETED_FOLDER_ID` και `ZOHO_MAIL_SKIPPED_FOLDER_ID`.

### 7. OpenRouter

Το `OPENROUTER_MODEL` **πρέπει** να είναι μοντέλο που δηλώνει
`structured_outputs` στα `supported_parameters` του OpenRouter. Αλλιώς
αγνοεί σιωπηλά το `response_format`, το zod validation αποτυγχάνει και **κάθε**
email καταλήγει σε `NEEDS_REVIEW` (D10). Ο έλεγχος το πιάνει και κρατά το
`/health/ready` σε `503` με ρητή αιτία, ενώ poller και worker μένουν σε παύση
(D18) — η εφαρμογή σηκώνεται κανονικά ώστε να μπορεί να διορθωθεί η ρύθμιση.

Έλεγχος ποια μοντέλα το υποστηρίζουν:

```bash
curl -s https://openrouter.ai/api/v1/models \
  | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")).data;
      console.log(d.filter(m=>(m.supported_parameters||[]).includes("structured_outputs"))
                   .map(m=>m.id).join("\n"))'
```

Δωρεάν μοντέλα που το υποστήριζαν στις **2026-07-28** (επαληθευμένο με την
παραπάνω εντολή):

```
google/gemma-4-26b-a4b-it:free
nvidia/nemotron-3-super-120b-a12b:free
nvidia/nemotron-nano-9b-v2:free
openai/gpt-oss-20b:free
```

### 8. Build και τρέξιμο

```bash
pnpm build
pnpm start:prod                       # ή: node apps/api/dist/main
```

Για **τοπικό** τρέξιμο χωρίς να χτυπηθεί το πραγματικό Zoho Mail:

```bash
POLLER_ENABLED=false node apps/api/dist/main
```

Χωρίς αυτό, και μόνο το boot ξεκινά κύκλο polling προς το πραγματικό API.
Ο worker, ο claim reaper και όλα τα endpoints δουλεύουν κανονικά.

### 9. Επαλήθευση

```bash
export ADMIN_TOKEN="$(grep '^ADMIN_BEARER_TOKEN=' apps/api/.env | cut -d= -f2-)"

curl -s http://localhost:3000/health          # 200 + mongodb/redis up
curl -s http://localhost:3000/health/ready    # + triage_worker up
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/metrics
```

Το `/metrics` επιστρέφει **7 μετρικές** (16 γραμμές `triage_*` μαζί με τα
buckets/labels των histograms):

```
triage_messages_total          counter  labels: decision, decision_path, shadow_mode
triage_llm_latency_ms          histogram labels: model
triage_llm_tokens_total        counter  labels: model, kind (input|output)
triage_queue_depth             gauge
triage_failures_total          counter  labels: stage
triage_circuit_breaker_open    gauge    (1 = ανοιχτό)
triage_poll_cycle_ms           histogram
```

## Τι λείπει πριν το **πρώτο πραγματικό** τρέξιμο

Ο κώδικας είναι ολοκληρωμένος (773 unit tests, 38 e2e, όλα πράσινα). Τα
παρακάτω είναι **λειτουργικά** κενά που πρέπει να κλείσουν πριν βγει από το
shadow mode:

1. **Χτίζουμε στο demo Desk org `919565358`** (`pointergr1774953979901`). Το
   production org `660405058` (`Pointer`) **δεν είναι προσβάσιμο** με το τρέχον
   token — επιστρέφει `403 OAUTH_ORG_MISMATCH` (D14), δηλαδή ο λογαριασμός που
   έδωσε το OAuth consent δεν είναι μέλος εκείνου του portal· **δεν** είναι θέμα
   scope. Η μετάβαση γίνεται με νέο refresh token που έχει πρόσβαση στο
   production, `pnpm zoho:discover --env-file apps/api/.env.production`, και `--diff` των
   δύο snapshots για να φανεί τι άλλαξε. Κανένα ID δεν είναι hardcoded.
2. **Τα ticket fields που βλέπει το discovery είναι του demo org.** Οι τιμές
   `category: General | Defects` και `subCategory: Sub General | Sub Defects`
   είναι τα **default** του Zoho Desk, όχι το σχήμα της Pointer — άρα το D4 δεν
   επιβεβαιώνεται ούτε καταρρίπτεται μέχρι να παρθεί snapshot από το
   `660405058`.
3. **Το `updatemessage` δεν έχει επιβεβαιωθεί από πραγματική κλήση.** Είναι το
   μόνο endpoint που απομένει: υλοποιημένο από την τεκμηρίωση, καλυμμένο μόνο
   με mocked tests, και το μοναδικό που **γράφει** (μετακίνηση email). Πρώτο
   τρέξιμο εκτός shadow mode **πάντα** με έλεγχο ότι τα email όντως
   μετακινούνται σε `Review`/`Ticketed`/`Skipped`.
4. **Οι φάκελοι `Ticketed` και `Skipped` δεν υπάρχουν ακόμα στον λογαριασμό.**
   Το D16 αλλάζει την αντιστοίχιση απόφασης→φάκελος (και μετονομάζει τον
   προορισμό των tickets σε `Ticketed`, δες D16), αλλά και οι δύο φάκελοι
   πρέπει να δημιουργηθούν πρώτα: `pnpm zoho:discover --create-folders`
   (idempotent — δεν πειράζει τον ήδη υπάρχοντα `Review`, ούτε τον παλιό
   `Processed`, που δεν τον διαχειρίζεται πια το script) και μετά συμπλήρωσε
   τα `ZOHO_MAIL_TICKETED_FOLDER_ID` και `ZOHO_MAIL_SKIPPED_FOLDER_ID`.

Κενά που **έκλεισαν** — αν συναντήσεις παλιότερη περιγραφή τους αλλού:

- **Τα σχήματα του Mail API επιβεβαιώθηκαν ζωντανά** (2026-07-28) και έβγαλαν
  **τέσσερα** σφάλματα, όλα διορθωμένα. Κοινή ρίζα: τα fixtures ήταν γραμμένα
  από την τεκμηρίωση, οπότε τα mocked tests επιβεβαίωναν λάθος σχήμα.
  - Το `messages/view` **δεν επιστρέφει `threadId`** — σε κανένα endpoint. Το
    κλειδί νήματος παράγεται πλέον από τα RFC 5322 headers (δες D5 και
    `apps/api/src/processing/thread-key.ts`).
  - Το content endpoint θέλει **folderId στο path**:
    `/folders/{folderId}/messages/{id}/content`. Χωρίς αυτό απαντά 404. Το
    `originalmessage` αντίθετα δουλεύει **χωρίς** folderId.
  - Το `data` του content είναι **αντικείμενο** `{messageId, content}`, όχι
    string. Διαβασμένο ως string, έσκαγε δύο stages παρακάτω με
    `text.replace is not a function`.
  - Το `originalmessage` απαντά **`application/json`**, όχι `message/rfc822`.
    Ήταν το χειρότερο από τα τέσσερα γιατί **δεν έσκαγε**: ο header parser
    διάβαζε το JSON σαν headers (`{"status"` ως όνομα header), δεν έβρισκε ποτέ
    `Auto-Submitted` ή `Message-ID`, και ο **κανόνας #1 σιωπηλά δεν έπιανε
    τίποτα** — κάθε auto-reply περνούσε στο LLM.
- Ο φάκελος `Review` (`/Review`) **υπάρχει** πλέον στον λογαριασμό και το ID
  του είναι στο `.env`. Δημιουργήθηκε με `pnpm zoho:discover --create-folders`
  (D15) — το app δεν δημιουργεί ποτέ φακέλους. Ο τότε δεύτερος φάκελος,
  `Processed`, δημιουργήθηκε μαζί του, αλλά το D16 αντικατέστησε τον
  προορισμό των tickets με τον `Ticketed` — νέο όνομα, ίδια θέση στην pipeline
  (δες D16 για το γιατί). Ο παλιός `Processed` μένει στον λογαριασμό, ανέπαφος
  και αδιαχείριστος πια από το script. Οι δύο φάκελοι εργασίας που απομένουν
  να δημιουργηθούν, `Ticketed` και `Skipped` (D16), δεν έχουν δημιουργηθεί
  ακόμα — δες το κενό #4 παραπάνω.
- Ο **έλεγχος των folder IDs υπάρχει**: το `ZohoMailClient` καλεί
  `listFolders()` και επικυρώνει και τα **τέσσερα** `ZOHO_MAIL_*_FOLDER_ID`
  (D15, D16). Από το D18 ο έλεγχος **δεν τρέχει στο boot** αλλά στο readiness
  (`GET /health/ready`, με cache 30''). Τρία σημεία που αξίζει να ξέρεις:
  - Folder ID που **δεν υπάρχει** στον λογαριασμό δίνει `503` με
    `FOLDER_NOT_FOUND` και τα ονόματα των μεταβλητών που φταίνε — και κρατά
    τον poller σε παύση, αντί να ρίξει τη διεργασία.
  - Αν το **Zoho δεν απαντήσει**, το αποτέλεσμα είναι πάλι `503` (όχι `500`):
    ο έλεγχος δεν ολοκληρώθηκε, άρα δεν θεωρούμαστε ρυθμισμένοι. Το σφάλμα δεν
    προωθείται σκόπιμα (μπορεί να περιέχει URL ή σώμα απάντησης).
  - Απενεργοποιείται με `ZOHO_VERIFY_FOLDERS_ON_BOOT=false`.

## Shadow mode

Το `SHADOW_MODE=true` (**default**) είναι ο τρόπος να μετρήσεις τι *θα* έκανε
το σύστημα χωρίς να αγγίξει τίποτα έξω. Ο έλεγχος γίνεται σε **ένα** σημείο —
το `act` stage — και καλύπτει και τη δημιουργία ticket, και το σχόλιο, και την
εγγραφή στο `thread_ticket_map`, και τη μετακίνηση του email. Η pipeline τρέχει
ολόκληρη κανονικά: το LLM καλείται, το `classification_audit` γεμίζει, το
`processed_messages` παίρνει status με `shadowMode: true`.

### Διάβασμα του report

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  'http://localhost:3000/admin/shadow-report' | jq
```

Χωρίς `from`/`to` καλύπτει τις **τελευταίες 24 ώρες**. Και οι δύο δέχονται
ISO ημερομηνίες:

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  'http://localhost:3000/admin/shadow-report?from=2026-07-20T00:00:00Z&to=2026-07-27T00:00:00Z' | jq
```

Το σχήμα της απάντησης:

```jsonc
{
  "range": { "from": "…", "to": "…" },
  "totals": {                    // απόφαση, όχι status
    "CREATE_TICKET": 0,          // ← ό,τι ΘΑ γινόταν ticket
    "APPEND_TO_TICKET": 0,
    "NEEDS_REVIEW": 0,
    "SKIP": 0,
    "FAILED": 0,
    "OTHER": 0                   // CLAIMED/CLASSIFIED — ενδιάμεσες καταστάσεις
  },
  "byDecisionPath": {
    "RULE": 0,                   // έκοψε κανόνας
    "THREAD_MATCH": 0,           // βρέθηκε υπάρχον thread
    "LLM": 0,                    // έκρινε το μοντέλο (και το LOW_CONFIDENCE εδώ)
    "FALLBACK": 0                // το LLM ΔΕΝ δούλεψε
  },
  "confidenceDistribution": [ { "bucket": "0.0-0.1", "count": 0 }, /* … 10 buckets */ ],
  "lowestConfidence": [          // τα 20 χαμηλότερα, για χειροκίνητο δειγματοληπτικό έλεγχο
    { "zohoMessageId": "…", "subject": "…", "confidence": 0.42, "decision": "NEEDS_REVIEW" }
  ]
}
```

Πώς διαβάζεται:

- **`byDecisionPath.FALLBACK` υψηλό** → το LLM δεν δουλεύει, δεν διστάζει.
  Δες σενάριο 4 του runbook.
- **`totals.OTHER` μη μηδενικό** → υπάρχουν μηνύματα κολλημένα σε `CLAIMED`.
  Σενάριο 7.
- **`confidenceDistribution` συγκεντρωμένο κάτω από τα thresholds** → είτε το
  μοντέλο είναι πολύ αδύναμο, είτε τα thresholds πολύ ψηλά.
- **`lowestConfidence`** → η λίστα που διαβάζεις με το μάτι πριν κλείσεις το
  shadow mode. Αν οι χειρότερες αποφάσεις είναι σωστές, το σύστημα είναι έτοιμο.

Το κλείσιμο του shadow mode και το rollback: σενάριο 8 του runbook.

## Πίνακας μεταβλητών περιβάλλοντος

Πηγή αλήθειας: [`apps/api/.env.example`](apps/api/.env.example) (ονόματα) και
[`apps/api/src/config/env.schema.ts`](apps/api/src/config/env.schema.ts) (defaults, validation).
**52 μεταβλητές, όλες παρακάτω.** Το app κάνει crash στο boot αν λείπει
οποιαδήποτε υποχρεωτική **bootstrap** μεταβλητή (υποδομή, secrets, region) —
και το μήνυμα απαριθμεί **όλα** τα λάθη μαζί, όχι μόνο το πρώτο. Οι
**λειτουργικές** ρυθμίσεις (D17) δεν ρίχνουν πια το boot: αν λείπουν, η
εφαρμογή σηκώνεται σε κατάσταση `UNCONFIGURED` (D18), το `/health/ready`
απαντά `503` με τη λίστα τους και ο poller/worker μένουν σε παύση μέχρι να
συμπληρωθούν — χωρίς restart.

### App

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `NODE_ENV` | `development` \| `test` \| `production`. Σε production τα logs είναι σκέτο JSON, αλλιώς περνούν από `pino-pretty`. | `development` | — |
| `PORT` | Θύρα του HTTP server (health, metrics, admin). | `3000` | — |
| `LOG_LEVEL` | pino level: `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal` \| `silent`. | `info` | — |

### MongoDB

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `MONGO_URI` | Connection string. Η Mongo είναι **η πηγή αλήθειας** του συστήματος. | — | **ναι** |

### Redis

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `REDIS_HOST` | Host του Redis (ουρά BullMQ, watermark, poller lock). | `localhost` | — |
| `REDIS_PORT` | Θύρα. **6380, όχι 6379** — δες `docker-compose.yml`. | `6380` | — |
| `REDIS_PASSWORD` | Κωδικός. Κενό = χωρίς auth. **Το `docker-compose.yml` το απαιτεί μη κενό** για να σηκωθεί. | `''` | — |
| `REDIS_TLS` | `true` \| `false`. Ενεργοποιεί TLS στο ioredis connection. | `false` | — |

### Zoho — base URLs και timeout

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ZOHO_ACCOUNTS_BASE_URL` | Endpoint OAuth. Region `.com` (D1) — ποτέ hardcoded. | `https://accounts.zoho.com` | — |
| `ZOHO_MAIL_BASE_URL` | Base URL του Mail API. | `https://mail.zoho.com` | — |
| `ZOHO_DESK_BASE_URL` | Base URL του Desk API. | `https://desk.zoho.com` | — |
| `ZOHO_HTTP_TIMEOUT_MS` | Όριο ανά HTTP κλήση προς Zoho. Χωρίς αυτό, ένα κρεμασμένο refresh κλειδώνει το mutex του service επ' αόριστον. | `15000` | — |

### Zoho OAuth (secrets)

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ZOHO_CLIENT_ID` | Client ID του **ενός** Self Client (D2). | — | **ναι** |
| `ZOHO_CLIENT_SECRET` | Client secret του ίδιου Self Client. | — | **ναι** |
| `ZOHO_MAIL_REFRESH_TOKEN` | Refresh token από το *Generate Code* με τα **Mail** scopes. Δεν λήγει, δεν κάνει rotation. | — | **ναι** |
| `ZOHO_DESK_REFRESH_TOKEN` | Refresh token από το *Generate Code* με τα **Desk** scopes. | — | **ναι** |

### Zoho Mail — IDs

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ZOHO_MAIL_ACCOUNT_ID` | Ο λογαριασμός που σαρώνεται. `pnpm zoho:discover`. | — | **ναι** |
| `ZOHO_MAIL_INBOX_FOLDER_ID` | Ο φάκελος που σαρώνει ο poller. | — | **ναι** |
| `ZOHO_MAIL_REVIEW_FOLDER_ID` | Προορισμός των `NEEDS_REVIEW`. Δημιουργείται με `--create-folders` (D15). | — | **ναι** |
| `ZOHO_MAIL_TICKETED_FOLDER_ID` | Προορισμός των `CREATE_TICKET`/`APPEND_TO_TICKET` — έγιναν ticket, φάκελος `Ticketed` (D16). Ίδια διαδικασία δημιουργίας. | — | **ναι** |
| `ZOHO_MAIL_SKIPPED_FOLDER_ID` | Προορισμός των `SKIP` (D16). Δημιουργείται με `--create-folders`. | — | **ναι** |
| `ZOHO_VERIFY_FOLDERS_ON_BOOT` | `true` → το readiness επικυρώνει ότι τα **τέσσερα** folder IDs υπάρχουν όντως (D15, D16)· ανύπαρκτο ID ή αποτυχία δικτύου δίνει `503` και παύση, όχι crash (D18). | `true` | — |

### Zoho Desk — IDs

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ZOHO_DESK_ORG_ID` | Το organization· μπαίνει ως header σε **κάθε** κλήση Desk. Σήμερα το demo org (D14). | — | **ναι** |
| `ZOHO_DESK_DEFAULT_DEPARTMENT_ID` | Το department του ticket όταν **δεν** έχει οριστεί λίστα τμημάτων. Με κενή `ZOHO_DESK_DEPARTMENTS` παίρνει κάθε ticket (D3/D20). | — | **ναι** |
| `ZOHO_DESK_DEPARTMENTS` | JSON λίστα από `{key, label, description, zohoDepartmentId}`. Μη κενή σημαίνει ότι το τμήμα το επιλέγει το LLM (D20). Ρυθμίζεται κανονικά από το admin API — το env υπάρχει για ομοιομορφία (D17). | `[]` | — |

### Κρυπτογράφηση

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `TOKEN_ENCRYPTION_KEY` | AES-256-GCM κλειδί για τα access tokens at rest. **Ακριβώς 64 hex χαρακτήρες** (`openssl rand -hex 32`). | — | **ναι** |

### OpenRouter

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `OPENROUTER_API_KEY` | API key. | — | **ναι** |
| `OPENROUTER_BASE_URL` | Base URL (OpenAI-compatible· χρησιμοποιείται το `openai` SDK, D10). | `https://openrouter.ai/api/v1` | — |
| `OPENROUTER_MODEL` | Ακριβές slug. **Πρέπει** να έχει `structured_outputs`. | — | **ναι** |
| `OPENROUTER_APP_URL` | Attribution header· φαίνεται στο dashboard του OpenRouter. Πρέπει να είναι έγκυρο URL αν δοθεί. | — (προαιρετικό) | — |
| `OPENROUTER_APP_TITLE` | Attribution header. | `zoho-triage` | — |
| `OPENROUTER_TIMEOUT_MS` | Όριο ανά κλήση ταξινόμησης. Ορίζει και το τελευταίο bucket του `triage_llm_latency_ms`. | `30000` | — |
| `OPENROUTER_MAX_RETRIES` | Επαναλήψεις μιας κλήσης πριν θεωρηθεί αποτυχία (μετρά στο circuit breaker). `0` = καμία. | `2` | — |
| `OPENROUTER_VERIFY_MODEL_ON_BOOT` | `true` → έλεγχος στο readiness ότι το μοντέλο έχει `structured_outputs`· `503` και παύση αν όχι (D18). **Μην το κλείσεις** χωρίς πολύ καλό λόγο. | `true` | — |
| `OPENROUTER_ENABLE_PROMPT_CACHE` | Ρητό `cache_control` στο system prompt. Δουλεύει μόνο σε μοντέλα που το υποστηρίζουν. | `false` | — |

### Κατώφλια ταξινόμησης

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `LLM_SUPPORT_CONFIDENCE_THRESHOLD` | Ελάχιστο confidence για να γίνει ticket ένα `isSupportRequest: true`. Κάτω από αυτό → `NEEDS_REVIEW`. Εύρος `0..1`. | `0.75` | — |
| `LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD` | Ελάχιστο confidence για να απορριφθεί ένα `isSupportRequest: false`. **Ψηλότερο επίτηδες**: η απόρριψη είναι το ακριβό λάθος. | `0.85` | — |
| `LLM_DEPARTMENT_CONFIDENCE_THRESHOLD` | Ελάχιστο `departmentConfidence` για να δημιουργηθεί ticket όταν υπάρχει λίστα τμημάτων (D20). Κάτω από αυτό → `NEEDS_REVIEW`, **κανένα ticket**. Χαμηλότερο από το support: η λάθος διαλογή διορθώνεται με ένα κλικ. | `0.7` | — |
| `LLM_CIRCUIT_BREAKER_FAILURES` | Συνεχόμενες αποτυχίες πριν ανοίξει το κύκλωμα. | `5` | — |
| `LLM_CIRCUIT_BREAKER_COOLDOWN_MS` | Πόσο μένει ανοιχτό πριν επιτραπεί **μία** δοκιμαστική κλήση (10 λεπτά). | `600000` | — |

### Pipeline

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `SHADOW_MODE` | `true` → καμία εγγραφή προς Desk/Mail. Η pipeline τρέχει ολόκληρη και το report γεμίζει. | `true` | — |
| `POLLER_ENABLED` | `false` → το instance δεν σαρώνει εισερχόμενα. Worker, reaper και endpoints δουλεύουν κανονικά. Απαραίτητο για τοπικό τρέξιμο χωρίς έγκυρα credentials Zoho. | `true` | — |
| `POLL_INTERVAL_SECONDS` | Περίοδος του κύκλου polling. Το lock κρατιέται 3 intervals. | `90` | — |
| `POLL_PAGE_SIZE` | Μηνύματα ανά σελίδα του `messages/view`. **Page size, όχι hard cap** (D8). | `50` | — |
| `POLL_MAX_PAGES` | Όριο ασφαλείας σελίδων ανά κύκλο· χωρίς αυτό ένα burst θα έκανε unbounded paging. | `20` | — |
| `POLL_OVERLAP_MINUTES` | Πόσο πίσω από το watermark ξαναδιαβάζει κάθε κύκλος. Προτιμάμε να δούμε δύο φορές ένα μήνυμα (το claim είναι idempotent) παρά μηδέν. | `10` | — |
| `CLAIM_REAPER_STALE_MINUTES` | Πόσο μένει `CLAIMED` ένα μήνυμα πριν θεωρηθεί stale και ξανα-μπει στην ουρά (D9). | `15` | — |
| `CLAIM_REAPER_MAX_ATTEMPTS` | Πάνω από τόσες ανακτήσεις το μήνυμα γίνεται `FAILED` αντί για ατέρμονο retry. | `5` | — |
| `QUEUE_CONCURRENCY` | Ταυτόχρονα jobs ανά worker. Ο βασικός μοχλός throughput — και ο βασικός τρόπος να φας 429 από Zoho/OpenRouter. | `3` | — |
| `MAX_CONTENT_CHARS` | Όριο κειμένου που φτάνει στο LLM μετά το normalize. | `6000` | — |

### Rule engine

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `BLOCKED_DOMAINS` | Comma-separated domains → `SKIP` (κανόνας 4). Το matching πιάνει και subdomains. Ο engine είναι **καθαρά αρνητικός** (D5). | `''` (κενή λίστα) | — |
| `DROP_SENDERS` | Comma-separated prefixes/patterns αποστολέα → `SKIP` (κανόνας 2). | `noreply@,no-reply@,mailer-daemon@,postmaster@,bounce@` | — |

### Admin / metrics

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ADMIN_BEARER_TOKEN` | Static bearer για `/admin/shadow-report` (και για `/metrics` όταν απαιτείται auth). **Ελάχιστο 16 χαρακτήρες** (`openssl rand -hex 24`). | — | **ναι** |
| `METRICS_REQUIRE_AUTH` | `false` → το `/metrics` ανοίγει χωρίς token (μόνο αν είναι σε κλειστό δίκτυο). | `true` | — |

## Εντολές

```bash
pnpm install
pnpm build                          # nest build
pnpm start:dev                      # watch mode
pnpm start:prod                     # node dist/main

pnpm test                           # 773 unit tests (jest, rootDir: src, *.spec.ts)
pnpm test:watch                     # watch — προτίμησέ το στον κύκλο TDD
pnpm test -- path/to/x.spec.ts      # ένα αρχείο
pnpm test:cov                       # coverage
pnpm test:e2e                       # 38 e2e (apps/api/test/jest-e2e.json, *.e2e-spec.ts)
pnpm test:scripts                   # 12 tests για τα helpers του scripts/ (node:test)

pnpm lint                           # eslint --fix
pnpm format                         # prettier

pnpm zoho:discover                  # IDs + snapshot στο .zoho-discovery/
pnpm zoho:discover --exchange-code <code> --service MAIL|DESK
pnpm zoho:discover --create-folders
```

## Endpoints

| Endpoint | Auth | Τι επιστρέφει |
|---|---|---|
| `GET /health` | — | **Liveness**: Mongo + Redis. 503 με `error.<component>` σε αποτυχία. |
| `GET /health/ready` | — | **Readiness**: τα παραπάνω **και** ζωντανός BullMQ worker (`triage_worker`). |
| `GET /metrics` | bearer (αν `METRICS_REQUIRE_AUTH=true`) | Prometheus text format. |
| `GET /admin/shadow-report?from=&to=` | bearer | Η αναφορά shadow mode (JSON). |

## Δομή του κώδικα

Αναλυτικό δέντρο αρχείων και service interfaces: [`plan/ARCHITECTURE.md`](plan/ARCHITECTURE.md).
Οι κλειδωμένες αποφάσεις (D1–D16) και το γιατί τους: [`plan/DECISIONS.md`](plan/DECISIONS.md).

Οι τέσσερις αρχές που δεν παραβιάζονται πουθενά:

- `processing/` **ορχηστρώνει** — δεν ξέρει λεπτομέρειες Zoho.
- `zoho/*` clients είναι **χαζοί HTTP wrappers** — καμία business logic.
- `classification/` είναι **pure** — normalized input → decision, κανένα I/O.
- Η πηγή αλήθειας είναι το **Mongo**, όχι ο φάκελος email.

Επιπλέον: κάθε log line φέρει `zohoMessageId` ως correlation id, και **ποτέ
περιεχόμενο email στα logs** — μόνο IDs, decisions και μετρικές.

## Διάγνωση προβλημάτων

Ένα section ανά σενάριο, με συμπτώματα → διάγνωση → ενέργεια:
[`docs/RUNBOOK.md`](docs/RUNBOOK.md).

Εκεί βρίσκεται και η ενότητα **[Τι δεν κάνει το service](docs/RUNBOOK.md#τι-δεν-κάνει-το-service)**
— διάβασέ την πριν σχεδιάσεις κάτι πάνω του.
