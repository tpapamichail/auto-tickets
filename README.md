# auto-tickets — Zoho Mail → Zoho Desk AI Triage

Το service σαρώνει τα εισερχόμενα ενός λογαριασμού **Zoho Mail**, κανονικοποιεί
και αποχαρακτηρίζει (redact) το περιεχόμενο κάθε email, το περνά από έναν
αρνητικό rule engine και —αν επιβιώσει— από ένα **LLM μέσω OpenRouter**.
Ανάλογα με την κρίση, δημιουργεί ticket στο **Zoho Desk**, το προσαρτά σε
υπάρχον ticket του ίδιου thread, το στέλνει για ανθρώπινη ματιά, ή το
απορρίπτει ως θόρυβο. Καμία ενέργεια δεν είναι σιωπηλή: κάθε μήνυμα καταλήγει
με ρητό status στη Mongo.

Ο χειριστής το βλέπει και το ρυθμίζει από ένα **τοπικό UI** (Nuxt SPA, D22):
dashboard λειτουργίας, εξερεύνηση triage με την αιτιολόγηση κάθε απόφασης,
φόρμα ρυθμίσεων, ιστορικό αλλαγών και ένα replay lab για να δοκιμάζει αλλαγές
prompt/μοντέλου/κατωφλιών πάνω σε πραγματικό ιστορικό πριν αγγίξουν το
παραγωγικό (D34) — χωρίς πρόσβαση στο filesystem και χωρίς restart.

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

Μετά το `finalize`, κάθε έκβαση σημαίνεται με μια από τρεις **dispositions**,
ρυθμιζόμενη ξεχωριστά ανά έκβαση (D24): `move` (μετακίνηση σε φάκελο —
προεπιλογή, η συμπεριφορά του D16), `label` (ετικέτα, το μήνυμα μένει στο
inbox) ή `both`. Με την προεπιλογή: `NEEDS_REVIEW` → φάκελος **Review**,
`SKIP` → φάκελος **Skipped**, ό,τι έγινε ticket
(`CREATE_TICKET`/`APPEND_TO_TICKET`) → φάκελος **Ticketed** — και το inbox
αδειάζει. Σε `label` το μήνυμα μένει εκεί που είναι· το inbox **δεν**
αδειάζει ποτέ, σκόπιμα (δες «Ρύθμιση disposition ανά έκβαση» παρακάτω).

## Δομή του repo

pnpm monorepo (D21) — δύο apps και ένα κοινό package:

```
auto-tickets/
  package.json          # root scripts — delegation με --filter
  pnpm-workspace.yaml
  docker-compose.yml    # mongo + redis για τοπική ανάπτυξη
  scripts/              # zero-dep εργαλεία (zoho-discover, smoke)
  apps/
    api/                # NestJS — pipeline, admin API.  Εδώ ζει το .env
    web/                # Nuxt 4 SPA — το UI του χειριστή.  Δικό του .env
  packages/
    shared/             # οι τύποι του wire contract, και για τα δύο apps
```

**Όλες οι εντολές τρέχουν από τη ρίζα.** Δύο συνέπειες που εκπλήσσουν:

- Το `.env` του backend είναι στο **`apps/api/.env`**, όχι στη ρίζα. Το
  `docker compose` όμως ψάχνει `.env` στη ρίζα — γι' αυτό η υποδομή σηκώνεται
  με `pnpm infra:up`, που περνά το `--env-file apps/api/.env`.
- Το `pnpm test` τρέχει **μόνο** τα tests του api. Τα tests του UI είναι
  `pnpm test:web`.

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

### 1. Εξαρτήσεις και αρχεία env

**Δύο** αρχεία env — ένα ανά app (D21):

```bash
pnpm install
cp apps/api/.env.example apps/api/.env    # όλες οι bootstrap μεταβλητές
cp apps/web/.env.example apps/web/.env    # δύο κλειδιά, μόνο για τον proxy
```

Το `apps/web/.env` έχει μόνο αυτά τα δύο:

| Μεταβλητή | Τιμή |
|---|---|
| `NUXT_API_BASE_URL` | Πού ακούει το api — `http://localhost:3000` |
| `NUXT_ADMIN_BEARER_TOKEN` | **Το ίδιο** με το `ADMIN_BEARER_TOKEN` του api |

Και τα δύο μένουν **server-side**: ο browser δεν τα βλέπει ποτέ (D22). Αν το
`NUXT_ADMIN_BEARER_TOKEN` λείπει, το UI σηκώνεται αλλά κάθε κλήση προς το admin
API γυρίζει `401`.

### 2. Τοπικά Mongo και Redis

Το `docker-compose.yml` απαιτεί το `REDIS_PASSWORD` να είναι **συμπληρωμένο**
(αλλιώς αρνείται να ξεκινήσει), και το διαβάζει από το `apps/api/.env`:

```bash
# βάλε τιμή στο REDIS_PASSWORD του apps/api/.env, π.χ.
openssl rand -hex 16

pnpm infra:up
pnpm infra:ps        # και τα δύο πρέπει να είναι "healthy"
```

Τα υπόλοιπα: `pnpm infra:down`, `pnpm infra:logs`.

> **Γιατί `pnpm infra:up` και όχι σκέτο `docker compose up -d`:** το compose
> ψάχνει `.env` **στη ρίζα** για να αναλύσει το `${REDIS_PASSWORD}` του
> `docker-compose.yml`, δεν το βρίσκει (έφυγε στο `apps/api/` με το D21) και
> σταματά με `required variable REDIS_PASSWORD is missing a value`. Τα
> `infra:*` scripts περνούν `--env-file apps/api/.env`. Το `env_file:` μέσα
> στα services δεν θα βοηθούσε: γεμίζει το περιβάλλον του container, όχι το
> interpolation του αρχείου — και θα έσπρωχνε όλα τα secrets σε ένα container
> Redis.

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
   πάρε `Client ID` και `Client Secret` → γράψ' τα στο `apps/api/.env`
   (`ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`).

2. **Generate Code #1 — Mail.** Scope:

   ```
   ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.folders.CREATE,ZohoMail.messages.READ,ZohoMail.messages.UPDATE
   ```

   > Το `folders.CREATE` χρειάζεται **μόνο** για το βήμα 6
   > (`--create-folders`). Το ίδιο το app δεν δημιουργεί ποτέ φακέλους (D15).
   > Αν σκοπεύεις να χρησιμοποιήσεις **ετικέτες** αντί για φακέλους (D24), δες
   > το βήμα 7 πριν κάνεις Generate Code — η ανάγνωση της λίστας ετικετών
   > θέλει ένα ακόμη scope που δεν είναι εδώ.

3. **Generate Code #2 — Desk.** Scope:

   ```
   Desk.basic.READ,Desk.search.READ,Desk.tickets.READ,Desk.tickets.CREATE,Desk.tickets.UPDATE,Desk.contacts.READ,Desk.contacts.CREATE
   ```

4. **Παγίδα:** το *Generate Code* δίνει **authorization code**, όχι refresh
   token. Έχουν την ίδια μορφή (`1000.xxx.yyy`), αλλά το code είναι **μιας
   χρήσης** και λήγει σε λίγα λεπτά. Αν μπει αυτούσιο στο `.env`, κάθε refresh
   αποτυγχάνει με `invalid_code`. Ανταλλαγή, αμέσως μετά το Generate (το script
   τρέχει από τη ρίζα και διαβάζει το `apps/api/.env`):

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

Αν το `apps/api/.env` έχει ήδη `ZOHO_DESK_ORG_ID`, το Desk ρωτά **μόνο** αυτό το org.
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

### 7. Ρύθμιση disposition ανά έκβαση — φάκελος, ετικέτα, ή και τα δύο (D24)

Ο φάκελος του βήματος 6 δεν είναι πια ο μόνος τρόπος να δείξει το σύστημα τι
έκανε. Κάθε έκβαση (`Review`/`Ticketed`/`Skipped`) έχει **δικό της**
`ZOHO_MAIL_*_DISPOSITION`, με τρεις τιμές:

| Τιμή | Τι κάνει | Φάκελος/ετικέτα χρειάζεται |
|---|---|---|
| `move` (**default**) | Μετακίνηση σε φάκελο — η συμπεριφορά του D16. | `ZOHO_MAIL_*_FOLDER_ID` |
| `label` | Ετικέτα Zoho Mail· το μήνυμα **μένει** στο inbox. | `ZOHO_MAIL_*_LABEL_ID` |
| `both` | Και τα δύο. | και τα δύο IDs |

Χωρίς καμία αλλαγή, όλα μένουν `move` — κανένα υπάρχον περιβάλλον δεν αλλάζει
συμπεριφορά. Το φάκελος-προορισμού παύει να είναι **υποχρεωτική** ρύθμιση: αν
μια έκβαση είναι `label`, ο αντίστοιχος φάκελος μπορεί να μείνει κενός· το
readiness ζητά μόνο ό,τι το επιλεγμένο disposition όντως χρειάζεται
(`DISPOSITION_TARGET_MISSING` αν λείπει).

> **Σε `label` το inbox δεν αδειάζει ποτέ.** Το μήνυμα μένει εκεί που είναι
> και σημειώνεται με ετικέτα — αυτό είναι το **σχεδιασμένο** τίμημα του D24,
> όχι διαρροή: ο poller ξαναβλέπει το ίδιο μήνυμα σε κάθε κύκλο, το claim
> είναι idempotent οπότε δεν ξαναγίνεται τίποτα, αλλά «πόσο γεμάτο είναι το
> inbox» παύει να είναι δείκτης υγείας του συστήματος.

**Η εφαρμογή ετικέτας δεν χρειάζεται νέο scope** — το υπάρχον
`ZohoMail.messages.UPDATE` αρκεί, επιβεβαιωμένο ζωντανά (D24). Η **λίστα**
ετικετών του discovery (`GET /admin/discovery/mail/labels`, και το
αντίστοιχο τμήμα του `pnpm zoho:discover`) χρειάζεται το scope
`ZohoMail.tags.READ` — **ζωντανά επιβεβαιωμένο** (2026-07-30, λογαριασμός
`thomas@pointer.gr`, 14 ετικέτες, D24), όχι πια εικασία από την τεκμηρίωση.
Με ένα Mail refresh token που το έχει, `502` **δεν** είναι πια η αναμενόμενη
απάντηση του `/admin/discovery/mail/labels`.

Αν δεις `502` (ή προειδοποίηση για ετικέτες στο `pnpm zoho:discover`) σε
δικό σου περιβάλλον, το token σου απλώς δεν έχει ακόμη το scope. Μέχρι να το
προσθέσεις: βρες το `labelId` με το μάτι (Zoho Mail → labels → πληροφορίες
ετικέτας στο URL) ή δώσ' το απευθείας στο `ZOHO_MAIL_*_LABEL_ID` — η
**εφαρμογή** δουλεύει κανονικά ακόμη κι όταν η **ανάγνωση** της λίστας δεν
δουλεύει. Νέο **Generate Code** για Mail (ίδια διαδικασία με το βήμα 4) που
να προσθέτει `ZohoMail.tags.READ`, μετά:

```bash
pnpm zoho:discover --exchange-code <code> --service MAIL
```

### 7α. Κανόνες τακτοποίησης των SKIPPED — προαιρετικοί, ανά κανόνα (D28)

Το disposition του βήματος 7 δίνει **μία** έκβαση σε όλα τα `SKIP`. Η
ρύθμιση `ZOHO_MAIL_SKIPPED_RULES` δίνει έκβαση **ανά κατηγορία** πάνω από
αυτή τη βάση: μια λίστα κανόνων, το καθένα με δικό του φάκελο/ετικέτα, και
το LLM αποφασίζει ποιος (αν κάποιος) ταιριάζει μέσα στην ίδια κλήση
ταξινόμησης — καμία δεύτερη κλήση, καμία δεύτερη ρύθμιση κατωφλιού εκτός
από το `LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD` παρακάτω. Ίδιο μοτίβο με το
`ZOHO_DESK_DEPARTMENTS` (D20): κενή λίστα σημαίνει «όπως πριν» — καμία
αλλαγή συμπεριφοράς χωρίς ρητή ρύθμιση.

Σχήμα JSON: λίστα από αντικείμενα `{key, label, description, disposition,
folderId?, labelId?, markAsRead}` — `disposition` είναι `move` \| `label` \|
`both`, με `folderId`/`labelId` υποχρεωτικά όποιο από τα δύο απαιτεί η
επιλεγμένη τιμή. Παράδειγμα με δύο κανόνες, διαφημιστικά σε φάκελο και
σημασμένα διαβασμένα, ενημερωτικά προγραμματισμού μόνο με ετικέτα:

```json
[
  {
    "key": "advertising",
    "label": "Διαφημιστικά",
    "description": "Ενημερωτικά/διαφημιστικά μηνύματα χωρίς αίτημα υποστήριξης — newsletters, προσφορές, ανακοινώσεις προμηθευτών.",
    "disposition": "move",
    "folderId": "4529000000123456",
    "markAsRead": true
  },
  {
    "key": "programming",
    "label": "Προγραμματισμός",
    "description": "Ενημερωτικά για θέματα προγραμματισμού/ανάπτυξης λογισμικού — χρήσιμα, δεν χρειάζονται ticket ούτε μετακίνηση.",
    "disposition": "label",
    "labelId": "4529000000654321"
  }
]
```

Ρυθμίζεται κανονικά από το admin API (φόρμα ρυθμίσεων, generated από το
schema) — το env υπάρχει για ομοιομορφία (D17), όπως και το
`ZOHO_DESK_DEPARTMENTS`.

Τρία πράγματα που **δεν** κάνουν αυτοί οι κανόνες:

- **Δεν** αγγίζουν ό,τι απορρίπτει ήδη ο rule engine πριν φτάσει στο LLM
  (`noreply@` και λοιπά auto-submitted, blocked domains). Αυτά τα `SKIP`
  παίρνουν πάντα την προεπιλεγμένη έκβαση του `ZOHO_MAIL_SKIPPED_DISPOSITION`
  — ο μοχλός για να αλλάξει ποιος αποστολέας φτάνει καν ως εδώ είναι το
  `dropSenders`, όχι οι κανόνες τακτοποίησης.
- **Δεν** στέλνουν τίποτα για ανθρώπινο έλεγχο. Κάτω από το
  `LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD` (ή με `skippedRule: none`) το
  μήνυμα μένει `SKIP` με την προεπιλεγμένη έκβαση — όχι `NEEDS_REVIEW`.
- **Δεν** επικυρώνονται από το readiness. Ο έλεγχος `ZOHO_VERIFY_FOLDERS_ON_BOOT`
  αφορά μόνο τα IDs του βήματος 7 (Review/Ticketed/Skipped, D15/D16/D24) — όχι
  τα `folderId`/`labelId` μέσα σε κάθε κανόνα. Ένα λάθος ID σε κανόνα δεν
  κλείνει το `/health/ready`· γίνεται ορατό ως warning (`MOVE_FAILED` /
  `LABEL_FAILED`) στα logs του act stage τη στιγμή που εφαρμόζεται.

### 7β. Αντιστοίχιση προτεραιοτήτων του Desk — προαιρετική (D31)

Το `priority` δεν είναι σταθερά του Zoho Desk: είναι **picklist που κάθε
οργανισμός παραμετροποιεί**. Το demo org δέχεται `High | Medium | Normal`
(D13), αλλά ένα άλλο org μπορεί να έχει `Low | Normal | Urgent`, ελληνικά
labels, ή πέντε σκαλιά — και τότε **κάθε** `createTicket` θα απορριπτόταν.

Η ρύθμιση `ZOHO_DESK_PRIORITIES` λύνει ακριβώς αυτό, με το μοτίβο των τμημάτων
(D20) και των κανόνων τακτοποίησης (D28): λίστα από
`{key, label, description, zohoPriority}`. Το μοντέλο βλέπει **μόνο** τα `key`
με τις περιγραφές τους — ποτέ την τιμή του Desk· η μετάφραση
`key` → `zohoPriority` γίνεται στο `act`.

```json
[
  {
    "key": "urgent",
    "label": "Επείγον",
    "description": "Πλήρης διακοπή υπηρεσίας — ο πελάτης δεν μπορεί να δουλέψει.",
    "zohoPriority": "High"
  },
  {
    "key": "normal",
    "label": "Κανονικό",
    "description": "Αίτημα που δεν εμποδίζει τη λειτουργία του πελάτη.",
    "zohoPriority": "Normal"
  }
]
```

**Κενή λίστα σημαίνει «όπως πριν»**, όχι «καμία προτεραιότητα»: το μοντέλο
κρίνει με `Normal | Medium | High` και η τιμή πάει **αυτούσια** στο Desk,
ακριβώς όπως πριν το D31. Κανένα υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά
χωρίς ρητή ενέργεια ανθρώπου.

Ρυθμίζεται κανονικά από τη φόρμα (`/settings`, ομάδα «Zoho Desk»), όπου κάθε
γραμμή διαλέγει το `zohoPriority` της από **λίστα με τις πραγματικές τιμές του
org** (`GET /admin/discovery/desk/priorities`). Αν η λίστα δεν έρθει —λείπει το
scope `Desk.settings.READ`, το org δεν εκθέτει το πεδίο, ή δεν απάντησε το
δίκτυο— το πεδίο πέφτει σε **ελεύθερο κείμενο** με ορατή εξήγηση αντί να
κλειδώσει. Αυτό που χάνεται είναι το dropdown και το ζωντανό validation, **όχι
η ίδια η ρύθμιση** (D19: «δεν ξέρω» δεν είναι «όχι»).

Δύο πράγματα που αξίζει να ξέρεις:

- **Λάθος τιμή μπλοκάρεται στην αποθήκευση.** Το PUT ρωτά το picklist του org
  και απορρίπτει με `422 PRIORITY_NOT_IN_ORG`, λέγοντας ποιο `key` φταίει και
  ποιες τιμές δέχεται το org. Ο έλεγχος καλύπτει τη στιγμή του PUT: αν αλλάξει
  το picklist από το Desk **μετά**, θα φανεί στην πρώτη αποτυχία δημιουργίας.
- **`key` εκτός λίστας σημαίνει `NEEDS_REVIEW`.** Αν το μοντέλο γυρίσει `key`
  που δεν υπάρχει στη ρύθμιση, το `act` δεν μαντεύει προεπιλογή — το μήνυμα
  πάει σε ανθρώπινο έλεγχο, όπως και στην ασυμφωνία τμήματος (D20).

### 8. OpenRouter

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

### 9. Τρέξιμο — api και web

Μία εντολή σηκώνει και τα δύο σε watch mode:

```bash
pnpm dev
```

| Τι | Θύρα | Τι σερβίρει |
|---|---|---|
| `apps/api` | **3000** | pipeline, `/health`, `/metrics`, `/admin/**` |
| `apps/web` | **3001** | το UI του χειριστή, και ο proxy του `/api/**` |

> ⚠️ **Το web δεν έχει authentication** (D22). Όποιος φτάνει στη θύρα 3001
> έχει πλήρη πρόσβαση στο admin API — ο proxy βάζει το bearer token μόνος του.
> Ο dev server δένει **επίτηδες** σε `localhost`. Έκθεση στο δίκτυο απαιτεί
> πρώτα απόφαση για authentication· μέχρι τότε, μόνο τοπικά.

#### Production build και τρέξιμο (χωρίς watch)

```bash
pnpm start:all                                      # build + api (:3000) + web (:3001)
```

Ένα Ctrl+C σταματά και τα δύο, και αν πέσει το ένα φεύγει και το άλλο — ένα
api που κρασάρει δεν αφήνει πίσω του web που δείχνει σφάλματα δικτύου σαν να
φταίει το UI. Ορίσματα: `--no-build` (σήκωμα χωρίς build), `--web-port`,
`--web-host`. Zero-dep, στο `scripts/start-all.mjs`.

Χειροκίνητα, όταν θέλεις τα δύο σε ξεχωριστά terminals:

```bash
pnpm build                                          # shared → api → web

pnpm start:prod                                     # api  → :3000
HOST=127.0.0.1 PORT=3001 \
  pnpm --filter @auto-tickets/web preview           # web  → :3001
```

Οι λεπτομέρειες που δεν συγχωρούν:

- **Το `PORT=3001` στο web είναι υποχρεωτικό.** Το `devServer.port` του
  `nuxt.config.ts` ισχύει μόνο σε `nuxt dev`· ο Nitro του build πέφτει στο
  default **3000** και συγκρούεται με το api.
- **Το cwd του api πρέπει να είναι το `apps/api/`.** Το `ConfigModule.forRoot()`
  δεν ορίζει `envFilePath`, οπότε το `.env` αναζητείται στο cwd — ένα
  `node apps/api/dist/main` από τη ρίζα σκάει στο boot με «Μη έγκυρες
  μεταβλητές περιβάλλοντος». Το `pnpm start:prod` κάνει το σωστό μόνο του·
  σκέτο node σημαίνει `cd apps/api && node dist/main`.

Αντίστοιχα για το web: χρησιμοποίησε `nuxt preview` και όχι απευθείας
`node apps/web/.output/server/index.mjs` — μόνο το πρώτο φορτώνει το
`apps/web/.env`. Με το σκέτο node περνάς τα `NUXT_API_BASE_URL` και
`NUXT_ADMIN_BEARER_TOKEN` μόνος σου στο περιβάλλον, αλλιώς ο proxy στέλνει
αιτήματα χωρίς token και το UI βλέπει 401.

Το `HOST=127.0.0.1` δεν είναι διακοσμητικό: η προειδοποίηση για το
authentication ισχύει **αυτούσια** εδώ, και σε αντίθεση με τον dev server ο
Nitro του build ακούει από μόνος του σε `0.0.0.0` — δηλαδή σε όλο το δίκτυο.

Για **τοπικό** τρέξιμο χωρίς να χτυπηθεί το πραγματικό Zoho Mail:

```bash
POLLER_ENABLED=false pnpm dev         # ή: POLLER_ENABLED=false pnpm start:prod
```

Χωρίς αυτό, και μόνο το boot ξεκινά κύκλο polling προς το πραγματικό API.
Ο worker, ο claim reaper και όλα τα endpoints δουλεύουν κανονικά.

### 10. Ρύθμιση από το UI

Οι **λειτουργικές** ρυθμίσεις (λογαριασμός, φάκελοι, org, τμήμα, μοντέλο,
κατώφλια, shadow mode) δεν χρειάζεται να μπουν στο `.env`: το σύστημα σηκώνεται
`UNCONFIGURED` (D18) και ρυθμίζεται από το UI.

1. Άνοιξε το **<http://localhost:3001/settings>**.
2. Η φόρμα παράγεται από το schema του api — κάθε ρύθμιση με την περιγραφή της.
   Όπου υπάρχει discovery (λογαριασμοί, φάκελοι, ετικέτες, orgs, τμήματα,
   προτεραιότητες, μοντέλα), το πεδίο είναι λίστα που γεμίζει **ζωντανά** από
   το Zoho/OpenRouter, όχι ελεύθερο κείμενο· δεν αντιγράφεις IDs στο χέρι. Όταν
   μια λίστα δεν έρθει, το πεδίο πέφτει σε ελεύθερο κείμενο με ορατή εξήγηση —
   ποτέ κλειδωμένο (D19).
3. Πάτα **Αποθήκευση**. Το api επικυρώνει πριν γράψει (D19): ρύθμιση που δείχνει
   σε ανύπαρκτο φάκελο, org, department ή τιμή προτεραιότητας απορρίπτεται με
   `422` και με το όνομα του πεδίου που φταίει.
4. Το προειδοποιητικό banner στην κορυφή **εξαφανίζεται** μόλις το
   `/health/ready` περάσει σε `200` — στο «όλα καλά» το UI δεν δείχνει τίποτα,
   επίτηδες. Δεν χρειάζεται restart: το gate αίρεται μόνο του μέσα σε 30''.

Το ιστορικό των αλλαγών (ποιος, πότε, τι άλλαξε) είναι στο
**<http://localhost:3001/history>**.

### 11. Επαλήθευση

```bash
export ADMIN_TOKEN="$(grep '^ADMIN_BEARER_TOKEN=' apps/api/.env | cut -d= -f2-)"

curl -s http://localhost:3000/health          # 200 + mongodb/redis up
curl -s http://localhost:3000/health/ready    # + triage_worker και settings up
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/metrics

curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3001/          # 200 — το UI
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3001/api/admin/stats  # 200 — ο proxy
```

Η τελευταία γραμμή είναι ο πραγματικός έλεγχος του proxy: `200` σημαίνει ότι το
token μπήκε από τον Nitro. `401` σημαίνει ότι λείπει ή είναι λάθος το
`NUXT_ADMIN_BEARER_TOKEN` του `apps/web/.env`· `502` ότι το api δεν σηκώθηκε.

Για ολοκληρωμένο έλεγχο ζωντανού instance — ότι η **τρέχουσα** ρύθμιση δείχνει
σε πράγματα που υπάρχουν πραγματικά: `pnpm smoke` (σενάριο 11 του runbook).

Το `/metrics` επιστρέφει **9 μετρικές** (≥17 γραμμές `triage_*` — ο αριθμός
μεγαλώνει με τα buckets των histograms και τα labels που έχουν εμφανιστεί):

```
triage_messages_total          counter  labels: decision, decision_path, shadow_mode
triage_llm_latency_ms          histogram labels: model
triage_llm_tokens_total        counter  labels: model, kind (input|output)
triage_queue_depth             gauge
triage_failures_total          counter  labels: stage
triage_circuit_breaker_open    gauge    (1 = ανοιχτό)
triage_poll_cycle_ms           histogram
triage_settings_ready          gauge    (0 = UNCONFIGURED, 1 = ρυθμισμένο)
triage_settings_problems       gauge    labels: code (MISSING_SETTING, …)
```

## Τι λείπει πριν το **πρώτο πραγματικό** τρέξιμο

Ο κώδικας είναι ολοκληρωμένος (2037 unit tests του api, 131 e2e, 404 tests του
web, 84 των scripts — όλα πράσινα). Τα παρακάτω είναι **λειτουργικά** κενά που
πρέπει να κλείσουν πριν βγει από το shadow mode:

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
3. **Η μετακίνηση του email δεν καταγράφεται πουθενά μόνιμα.** Το `finalize`
   γράφει πρώτα στη Mongo και μετά μετακινεί· αποτυχία της μετακίνησης βγάζει
   `warn` στα logs και **δεν** αλλάζει το status (σκόπιμα — η Mongo είναι η
   πηγή αλήθειας). Άρα ένα `TICKETED` στη Mongo δεν αποδεικνύει από μόνο του
   ότι το email έφυγε από τα εισερχόμενα. Στο πρώτο τρέξιμο εκτός shadow mode,
   κοίτα τους φακέλους `Review`/`Ticketed`/`Skipped` στο Zoho Mail με το μάτι.

Κενά που **έκλεισαν** — αν συναντήσεις παλιότερη περιγραφή τους αλλού:

- **Οι τρεις φάκελοι εργασίας υπάρχουν** (2026-07-29): `Review`, `Ticketed` και
  `Skipped` δημιουργήθηκαν με `pnpm zoho:discover --create-folders` (D15, D16)
  και τα IDs τους είναι στο `apps/api/.env`. Το readiness τα επικυρώνει σε κάθε
  έλεγχο — `settings: up` σημαίνει ότι το inbox και ό,τι folder id χρησιμοποιεί
  το ενεργό disposition υπάρχουν όντως στον λογαριασμό (από το D24 οι τρεις
  φάκελοι-προορισμοί δεν είναι πια υποχρεωτικοί από μόνοι τους — μόνο όταν το
  disposition της αντίστοιχης έκβασης τους ζητά, δες «Ρύθμιση disposition ανά
  έκβαση» στο setup).
- **Το σύστημα έχει τρέξει εκτός shadow mode**: υπάρχουν μηνύματα με
  `shadowMode: false` και πραγματικό `deskTicketId`, δηλαδή η αλυσίδα
  poll → classify → act → finalize έχει δουλέψει άκρη σε άκρη με πραγματικά
  δεδομένα.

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
- Ο πρώτος φάκελος που δημιουργήθηκε ήταν ο `Review` (`/Review`), με
  `pnpm zoho:discover --create-folders` (D15) — το app δεν δημιουργεί ποτέ
  φακέλους. Μαζί του είχε δημιουργηθεί και ένας `Processed`, αλλά το D16
  αντικατέστησε τον προορισμό των tickets με τον `Ticketed` — νέο όνομα, ίδια
  θέση στην pipeline (δες D16 για το γιατί). Ο παλιός `Processed` μένει στον
  λογαριασμό, ανέπαφος και αδιαχείριστος πια από το script.
- Ο **έλεγχος των folder IDs υπάρχει**: το `ZohoMailClient` καλεί
  `listFolders()` και επικυρώνει το `ZOHO_MAIL_INBOX_FOLDER_ID` πάντα, και τα
  τρία `ZOHO_MAIL_{REVIEW,TICKETED,SKIPPED}_FOLDER_ID` **μόνο** όσα από αυτά
  χρησιμοποιεί το ενεργό disposition — με την προεπιλογή `move` παντού είναι
  και τα τέσσερα, όπως πριν (D15, D16, D24). Από το D18 ο έλεγχος **δεν
  τρέχει στο boot** αλλά στο readiness (`GET /health/ready`, με cache 30'').
  Τρία σημεία που αξίζει να ξέρεις:
  - Folder ID που **δεν υπάρχει** στον λογαριασμό δίνει `503` με
    `FOLDER_NOT_FOUND` και τα ονόματα των μεταβλητών που φταίνε — και κρατά
    τον poller σε παύση, αντί να ρίξει τη διεργασία.
  - Αν το **Zoho δεν απαντήσει**, το αποτέλεσμα είναι πάλι `503` (όχι `500`):
    ο έλεγχος δεν ολοκληρώθηκε, άρα δεν θεωρούμαστε ρυθμισμένοι. Το σφάλμα δεν
    προωθείται σκόπιμα (μπορεί να περιέχει URL ή σώμα απάντησης).
  - Απενεργοποιείται με `ZOHO_VERIFY_FOLDERS_ON_BOOT=false`.

## Το UI του χειριστή

Έξι σελίδες στο `http://localhost:3001` (D22, D23):

| Σελίδα | Τι δείχνει |
|---|---|
| `/` **Dashboard** | Τι αποφάσισε το σύστημα τις τελευταίες ώρες (24h / 7 μέρες): κατανομή status, ποιος έκρινε (κανόνας, thread, LLM, fallback), και ο πίνακας του shadow report — τι *θα* γινόταν ticket. |
| `/triage` **Triage** | Κάθε μήνυμα που πέρασε από την pipeline, με φίλτρα (status, ποιος έκρινε, λόγος της απόφασης, αναζήτηση σε θέμα/αποστολέα, εύρος ημερομηνιών) και σελιδοποίηση **server-side**. |
| `/triage/:id` **Λεπτομέρεια** | Η απάντηση στο «γιατί αυτό το email κατέληξε εκεί;»: η απόφαση με το confidence και την αιτιολόγησή της, το ticket, και το πλήρες audit της κλήσης στο LLM (μοντέλο, tokens, latency, prompt version, ό,τι είδε το μοντέλο μετά το redact). |
| `/settings` **Ρυθμίσεις** | Η φόρμα που παράγεται από το schema του api· κάθε αλλαγή πιάνει χωρίς restart. |
| `/history` **Ιστορικό** | Ποιος άλλαξε τι και πότε, με diff ανά αλλαγή. |
| `/replay`, `/replay/:id` **Replay lab** (D34) | Φόρμα πειράματος με προεπισκόπηση κόστους, λίστα runs με ζωντανή πρόοδο, και πίνακας diff «τι θα άλλαζε» ανά μήνυμα — δες «Replay lab» παρακάτω. |

Τρία όρια που είναι **σχεδίαση**, όχι έλλειψη:

- **Read-only, με μία ρητή εξαίρεση: τρεις ενέργειες πάνω σε `NEEDS_REVIEW`**
  (D23/D33). Κάθε άλλο status — `TICKETED`, `SKIPPED`, ό,τι κι αν είναι —
  μένει όπως το άφησε η pipeline, καμία ενέργεια πάνω του. Πάνω σε
  `NEEDS_REVIEW` ο χειριστής έχει **approve**, **dismiss** και **rerun** — δες
  «Πώς αδειάζει η ουρά review» παρακάτω. Ό,τι δεν καλύπτουν αυτά τα τρία
  γίνεται ακόμη στο Zoho Desk και στον φάκελο `Review`, εκεί που ήδη
  δουλεύουν οι agents.
- **Καμία κλήση προς Zoho ανά προβολή** (D23). Το UI διαβάζει μόνο τη Mongo. Οι
  μόνες εξαιρέσεις είναι το discovery μέσα στη φόρμα ρυθμίσεων και η μία
  ζωντανή ανάγνωση Mail που κάνει το approve τη στιγμή της ενέργειας (D33) —
  και οι δύο on-demand, μετά από ρητή ανθρώπινη ενέργεια, ποτέ ανά προβολή
  σελίδας.
- **Χωρίς σώμα email αποθηκευμένο** (D23). Το κοντινότερο που δίνει η
  λεπτομέρεια είναι το κείμενο που είδε το μοντέλο, ήδη redacted. Για το
  πλήρες email εκτός approve, το UI σου δίνει το `zohoMessageId` — το ανοίγεις
  στο Zoho Mail.

### Πώς αδειάζει η ουρά review (D33)

Στη λεπτομέρεια ενός μηνύματος (`/triage/:id`) με status `NEEDS_REVIEW`
εμφανίζονται τρία κουμπιά — ανενεργά με ορατή εξήγηση όταν το σκαλί
λειτουργίας δεν τα επιτρέπει (D29), ποτέ κρυμμένα:

| Ενέργεια | Τι κάνει | Ελάχιστο σκαλί λειτουργίας (D29) |
|---|---|---|
| **Δημιουργία ticket** (approve) | Δημιουργεί το ticket στο Zoho Desk με τα πεδία της κρίσης του LLM προσυμπληρωμένα — category, τμήμα, προτεραιότητα — καθένα επεξεργάσιμο πριν από την επιβεβαίωση. | `shadowMode: false` **και** `deskWritesEnabled: true` |
| **Απόρριψη** (dismiss) | Κλείνει το μήνυμα ως `SKIPPED` και εφαρμόζει το disposition των SKIPPED (φάκελος/ετικέτα, D24). | `shadowMode: false` |
| **Ξανατρέξιμο** (rerun) | Ξαναπερνά το μήνυμα από **ολόκληρη** την pipeline με φρέσκο snapshot ρυθμίσεων. | κανένα — η pipeline σέβεται μόνη της το σκαλί ενεργό εκείνη τη στιγμή |

**Το rerun ξαναρωτά το μοντέλο.** Κάθε κλικ είναι μία πλήρης κλήση LLM με το
κόστος tokens που αυτό συνεπάγεται — δεν είναι δωρεάν retry, και δεν διαβάζει
ξανά την παλιά απόφαση (`forceFreshClassification`). Δεν βγάζει πάντα ticket:
το μήνυμα μπορεί να καταλήξει σε **οποιαδήποτε** έκβαση της pipeline, ξανά
`NEEDS_REVIEW` περιλαμβανομένης, αν το μοντέλο ξαναδιστάσει.

Τι σημαίνουν στην πράξη τα σφάλματα:

- **`409`** — το μήνυμα άλλαξε κατάσταση στο μεταξύ (διπλό κλικ, δεύτερη
  καρτέλα, ή κάποιος άλλος πρόλαβε). Η ενέργεια **δεν** εκτελείται δεύτερη
  φορά· το UI δείχνει «η κατάσταση άλλαξε» και ξαναφορτώνει τη λεπτομέρεια.
  Δεν σημαίνει λάθος χειριστή.
- **`422`** — η ενέργεια δεν επιτρέπεται ή το αίτημα δεν είναι πλήρες. Πιο
  συχνές αιτίες: `SHADOW_MODE` ή `DESK_WRITES_DISABLED` (το σκαλί λειτουργίας
  του D29 δεν το επιτρέπει ακόμη και για ρητή εντολή χειριστή — άνοιξε τις
  ρυθμίσεις), ή στο approve `CLASSIFICATION_REQUIRED` /
  `UNKNOWN_DEPARTMENT` / `UNKNOWN_PRIORITY` — λείπει κρίση του μοντέλου για
  κάποιο υποχρεωτικό πεδίο, ή η τιμή που δόθηκε δεν υπάρχει στις ρυθμισμένες
  λίστες.
- **`502`** στο approve — το Zoho (Mail ή Desk) δεν απάντησε· το μήνυμα
  επιστρέφει αυτόματα σε `NEEDS_REVIEW` και δεν μένει ποτέ κλειδωμένο σε
  ενδιάμεση κατάσταση χωρίς ticket.

Κάθε ενέργεια αφήνει γραμμή στο ίχνος `operatorActions[]`, ορατό στη
λεπτομέρεια δίπλα στο audit — ποια ενέργεια, πότε, με ποιες παραμέτρους, τι
βγήκε. Ένα ticket που δημιούργησε άνθρωπος φέρει `decisionPath: OPERATOR` και
ξεχωρίζει έτσι για πάντα από ό,τι έκρινε το μοντέλο.

## Shadow mode και τα τρία σκαλιά λειτουργίας

Το `SHADOW_MODE=true` (**default**) είναι ο τρόπος να μετρήσεις τι *θα* έκανε
το σύστημα χωρίς να αγγίξει τίποτα έξω. Ο έλεγχος γίνεται σε **ένα** σημείο —
το `act` stage — και καλύπτει και τη δημιουργία ticket, και το σχόλιο, και την
εγγραφή στο `thread_ticket_map`, και τη μετακίνηση του email. Η pipeline τρέχει
ολόκληρη κανονικά: το LLM καλείται, το `classification_audit` γεμίζει, το
`processed_messages` παίρνει status με `shadowMode: true`.

Ανάμεσα στο shadow mode και την πλήρη λειτουργία υπάρχει **τρίτο σκαλί**: το
`DESK_WRITES_ENABLED=false` κόβει μόνο τις εγγραφές προς το Zoho Desk, ενώ η
διαλογή στο Zoho Mail —ετικέτες, φάκελοι, κανόνες τακτοποίησης, σήμανση
διαβασμένου— τρέχει κανονικά (D29). Οι δύο ρυθμίσεις διαβάζονται **μαζί**:

| `SHADOW_MODE` | `DESK_WRITES_ENABLED` | Πώς λέγεται | Τι συμβαίνει |
|:--:|:--:|---|---|
| `true` | αδιάφορο | **Παρατήρηση** | Η pipeline τρέχει ολόκληρη· τίποτα δεν αγγίζεται σε Desk ή Mail. Το `shadow-report` γεμίζει. |
| `false` | `false` | **Διαλογή στο Mail** | Ετικέτες, φάκελοι και κανόνες μπαίνουν στα αληθινά email. **Κανένα ticket.** Το status γράφεται κανονικά (`TICKETED` χωρίς `deskTicketId`). |
| `false` | `true` | **Πλήρης λειτουργία** | Tickets, σχόλια, `thread_ticket_map` και έκβαση στο Mail. |

Και οι δύο ρυθμίζονται από το UI (ομάδα «Επεξεργασία»), χωρίς restart. Στο
δεύτερο σκαλί το Triage Explorer δείχνει δικό του badge στα μηνύματα που δεν
έγιναν ticket — ένα κενό `deskTicketId` δεν διαβάζεται ποτέ ως αποτυχία του
Desk. Στη Mongo το ίχνος είναι το πεδίο `deskWritesEnabled` του
`processed_messages`.

Δύο πράγματα **δεν** επικυρώνονται στο δεύτερο σκαλί, εγγενώς: το μονοπάτι
`APPEND_TO_TICKET` (χωρίς ticket δεν γράφεται `thread_ticket_map`, οπότε κάθε
απάντηση σε νήμα φαίνεται ως νέο `CREATE_TICKET`) και η **επιλογή** τμήματος,
που δεν αποτυπώνεται σε ετικέτα — διαβάζεται από τη λεπτομέρεια του μηνύματος
στο Triage Explorer. Η *ρύθμιση* των τμημάτων πάντως επικυρώνεται: η
αντιστοίχιση τρέχει πριν κοπούν οι εγγραφές, και λάθος τμήμα δίνει
`NEEDS_REVIEW` όπως και στην πλήρη λειτουργία.

Η σειρά της σταδιακής έναρξης είναι σενάριο 8 του runbook.

### Διάβασμα του report

Ο εύκολος τρόπος είναι το **dashboard** (`http://localhost:3001/`) — τα ίδια
δεδομένα, με επιλογή περιόδου. Με curl:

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

## Replay lab (D34)

Πριν αλλάξεις `PROMPT_VERSION`, μοντέλο ή κατώφλια στην παραγωγή, δοκίμασέ το
πρώτα πάνω σε πραγματικό ιστορικό. Δύο πραγματικά incidents θα τα είχε πιάσει
ένα ξανατρέξιμο offline πριν φτάσουν στην παραγωγή:

- **D27** — με το default `temperature: 1.0` του API, έξι πανομοιότυπα emails
  πήραν αντιφατικές αποφάσεις. Ένα replay run πάνω στο ίδιο corpus με δύο
  διαφορετικές θερμοκρασίες θα το έδειχνε αμέσως στο diff, πριν αλλάξει
  κανείς τη ρύθμιση.
- **D32** — το `confidence` διαβαζόταν ανάποδα από το prompt και έστελνε σε
  `NEEDS_REVIEW` emails που το μοντέλο είχε αναγνωρίσει με βεβαιότητα ως
  θόρυβο. Ένα replay πριν και μετά την αλλαγή του prompt θα έδειχνε τη
  μετατόπιση στη στήλη `decision.kind`.

Το replay lab (`/replay` στο UI, `/admin/replay/*` στο api) κάνει ακριβώς
αυτό: παίρνει ιστορικά μηνύματα από το `classification_audit`, ξαναχτίζει το
system prompt με **υποψήφιες** ρυθμίσεις (τρέχουσες συγχωνευμένες με τα
overrides του πειράματος — μοντέλο, θερμοκρασία, κατώφλια, λίστες
τμημάτων/κανόνων/προτεραιοτήτων), και στέλνει ξανά στο μοντέλο το
αποθηκευμένο `sentPrompt` (D30) **αυτούσιο**. Δείχνει σε πίνακα ποιες
αποφάσεις θα άλλαζαν.

### Τι κοστίζει

Κάθε run είναι **πραγματικά tokens σε πραγματικό πάροχο** — όχι simulation.
Το `POST /admin/replay/preview` είναι **υποχρεωτικό βήμα** πριν το `create`:
δείχνει πόσα μηνύματα ταιριάζουν στα φίλτρα, πόσα είναι επιλέξιμα (μόνο όσα
έχουν αποθηκευμένο `sentPrompt`, δηλαδή μετά το T72), και μια εκτίμηση
tokens βασισμένη στο `usage` των αρχικών κλήσεων. Το per-key validation των
overrides τρέχει και στο preview, ώστε μια «δωρεάν» προεπισκόπηση να μη
δείχνει κόστος για config που θα απορριπτόταν στην πράξη. Ο έλεγχος
`structured_outputs` του υποψήφιου μοντέλου (D10) τρέχει **μόνο στο create**:
είναι κλήση προς τον πάροχο, και το preview το καλεί ο χειριστής
επανειλημμένα καθώς παίζει με τα φίλτρα.

Ταβάνι: `REPLAY_MAX_MESSAGES = 500` ανά run — σταθερά στον κώδικα, όχι
ρύθμιση επεξεργάσιμη από τη φόρμα (ίδιος λόγος με τα κατώφλια redaction του
D25: ένα όριο κόστους/ασφαλείας που χαλαρώνει από τη φόρμα δεν είναι όριο).
Αίτημα με μεγαλύτερο `limit` ψαλιδίζεται σιωπηλά ως προς τη φόρμα αλλά **όχι**
σιωπηλά ως προς το αποτέλεσμα: το πραγματικό `filters.limit` που εφαρμόστηκε
γράφεται στο run.

### Τι δεν απαντά

- **Redaction και normalization** — το replay ξεκινά από το ήδη-redacted
  `sentPrompt`. Αλλαγή στο `common/text/*` (D25) δεν αξιολογείται εδώ· γι'
  αυτήν υπάρχουν τα fixtures αληθινών emails
  (`redactor.fixtures.spec.ts`).
- **Παλιός κώδικας prompt.** Το replay τρέχει πάντα τον prompt code του
  build που το εκτελεί (το τρέχον `PROMPT_VERSION`) — δεν υπάρχει τρόπος να
  ξανατρέξει μια παλιότερη έκδοση του prompt. Η σύγκριση είναι πάντα «τι
  αποφασίστηκε τότε» έναντι «τι θα αποφάσιζε ο **σημερινός** κώδικας»· όχι
  τότε έναντι τότε.
- **Ο rule engine.** Το replay ξεκινά από όπου ξεκινά η κλήση LLM — δεν
  ξαναπερνά fetch/normalize/rule engine. Μηνύματα που ο κανόνας θα είχε
  απορρίψει πριν φτάσουν καν στο LLM δεν έχουν καν `sentPrompt`.

### Πώς διαβάζεται ένα diff

Ο πίνακας δείχνει, ανά μήνυμα, την παλιά απόφαση δίπλα στη νέα και ποια
πεδία άλλαξαν (`isSupportRequest`, `category`, `department`, `priority`,
`skippedRule`, `decision.kind`). **Μια αλλαγή απόφασης δεν είναι αυτόματα
λάθος** — ο πίνακας δείχνει τι *θα* άλλαζε, την κρίση για το αν αυτό είναι
βελτίωση ή παλινδρόμηση την κάνει άνθρωπος, κοιτάζοντας τα συγκεκριμένα
emails που άλλαξαν (link απευθείας στη λεπτομέρεια triage κάθε μηνύματος). Η
σύνοψη tokens που φαίνεται στη σελίδα του diff είναι **της τρέχουσας σελίδας
μόνο**, όχι σύνολο του run.

### Ένα κολλημένο run ξεμπλοκάρει μόνο του (D35)

Δεν υπάρχει cancel ούτε resume στη v1 (ρητή απόφαση, D34, αμετάβλητη). Αν η
διεργασία τερματιστεί βίαια ενώ ένα run είναι `RUNNING` (crash, `docker
kill`, deploy στη μέση), το run **δεν** μένει `RUNNING` για πάντα πια: ο
`ReplayReaperService` (`apps/api/src/replay/replay-reaper.service.ts`) τρέχει
κάθε 5 λεπτά και κλείνει σε `FAILED` κάθε run χωρίς πρόοδο πάνω από το
κατώφλι, με την αιτία γραμμένη στο `error` — ορατή στη σελίδα του run (T90)
χωρίς να χρειάζεται logs.

Δύο κατώφλια, σταθερά στον κώδικα (δεν είναι ρύθμιση, δεν αλλάζουν από τη
φόρμα):

| Κατάσταση | Κατώφλι | Γιατί |
|---|---|---|
| `RUNNING` | **15 λεπτά** χωρίς `updatedAt` να προχωρά | ~10× το χειρότερο ρεαλιστικό διάστημα χωρίς πρόοδο ανά μήνυμα: `OPENROUTER_TIMEOUT_MS` (30s) × 3 προσπάθειες + backoff ≈ 91s. Αντέχει ακόμη και τριπλάσιο timeout χωρίς false positive. |
| `PENDING` | **10 λεπτά** χωρίς να το πιάσει worker | το μόνο νόμιμο διάστημα αναμονής είναι restart/deploy· μετά τα 10 λεπτά το job δεν αργεί, λείπει (flush του Redis, χαμένο connection). |

Επειδή ο reaper τρέχει κάθε 5 λεπτά, η **πραγματική** μέγιστη καθυστέρηση
ανίχνευσης είναι **20 λεπτά** για ένα κολλημένο `RUNNING` και **15 λεπτά** για
ένα κολλημένο `PENDING` — αυτό είναι το «πόσο περιμένω» που μετράει ο
χειριστής, όχι το σκέτο κατώφλι. Όσο διαρκεί αυτό το παράθυρο, το `POST
/admin/replay` εξακολουθεί να απαντά `409`: ο χειριστής απλώς **περιμένει**,
δεν χρειάζεται πια να παρέμβει.

**Ο επεξεργαστής (processor) σέβεται τον reaper.** Αν ο reaper κλείσει ένα
run ενώ ο worker του ζει ακόμη (αργούσε, δεν είχε πεθάνει), ο βρόχος ελέγχει
την κατάσταση του run πριν από κάθε κλήση στο μοντέλο και σταματά μόλις δεν
είναι πια `RUNNING` — με `warn` στα logs, χωρίς άλλη εγγραφή αποτελέσματος.

**Η χειροκίνητη διόρθωση στη Mongo παραμένει έγκυρη διέξοδος** για όποιον δεν
θέλει να περιμένει το κατώφλι: σύνδεση και αλλαγή του `status` του κολλημένου
εγγράφου στο `replay_runs` σε `FAILED` (ή διαγραφή του). Δεν είναι πια η
**μόνη** λύση — είναι η γρήγορη, όχι η απαιτούμενη.

## Πίνακας μεταβλητών περιβάλλοντος

Πηγή αλήθειας: [`apps/api/.env.example`](apps/api/.env.example) (ονόματα) και
[`apps/api/src/config/env.schema.ts`](apps/api/src/config/env.schema.ts) (defaults, validation).
**63 μεταβλητές του api, όλες παρακάτω** — συν τις δύο του `apps/web/.env`
(`NUXT_API_BASE_URL`, `NUXT_ADMIN_BEARER_TOKEN`, βήμα 1 του setup).
Το app κάνει crash στο boot αν λείπει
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
| `ZOHO_MAIL_INBOX_FOLDER_ID` | Ο φάκελος που σαρώνει ο poller. Καμία ρύθμιση disposition τον αφορά — μένει πάντα υποχρεωτικός. | — | **ναι** |
| `ZOHO_MAIL_REVIEW_DISPOSITION` | `move` \| `label` \| `both` για τα `NEEDS_REVIEW` (D24). | `move` | — |
| `ZOHO_MAIL_REVIEW_FOLDER_ID` | Προορισμός των `NEEDS_REVIEW` όταν το disposition είναι `move`/`both`. Δημιουργείται με `--create-folders` (D15). **Δεν** είναι πια υποχρεωτικό από μόνο του — δες `ZOHO_MAIL_REVIEW_DISPOSITION`. | — | βλ. disposition |
| `ZOHO_MAIL_REVIEW_LABEL_ID` | Ετικέτα των `NEEDS_REVIEW` όταν το disposition είναι `label`/`both` (D24). `pnpm zoho:discover` τη βρίσκει μόνο αν το token έχει το scope ανάγνωσης ετικετών — δες «Ρύθμιση disposition ανά έκβαση» στο setup. | — | βλ. disposition |
| `ZOHO_MAIL_TICKETED_DISPOSITION` | `move` \| `label` \| `both` για `CREATE_TICKET`/`APPEND_TO_TICKET` (D24). | `move` | — |
| `ZOHO_MAIL_TICKETED_FOLDER_ID` | Προορισμός των `CREATE_TICKET`/`APPEND_TO_TICKET` όταν το disposition είναι `move`/`both` — έγιναν ticket, φάκελος `Ticketed` (D16). Ίδια διαδικασία δημιουργίας. | — | βλ. disposition |
| `ZOHO_MAIL_TICKETED_LABEL_ID` | Ετικέτα των `CREATE_TICKET`/`APPEND_TO_TICKET` όταν το disposition είναι `label`/`both`. | — | βλ. disposition |
| `ZOHO_MAIL_SKIPPED_DISPOSITION` | `move` \| `label` \| `both` για τα `SKIP` (D24). | `move` | — |
| `ZOHO_MAIL_SKIPPED_FOLDER_ID` | Προορισμός των `SKIP` όταν το disposition είναι `move`/`both` (D16). Δημιουργείται με `--create-folders`. | — | βλ. disposition |
| `ZOHO_MAIL_SKIPPED_LABEL_ID` | Ετικέτα των `SKIP` όταν το disposition είναι `label`/`both`. | — | βλ. disposition |
| `ZOHO_MAIL_SKIPPED_RULES` | JSON λίστα κανόνων τακτοποίησης SKIPPED — `{key, label, description, disposition, folderId?, labelId?, markAsRead}` (D28). Μη κενή σημαίνει ότι το LLM επιλέγει κανόνα ανά μήνυμα — δες «Κανόνες τακτοποίησης των SKIPPED» στο setup. Ρυθμίζεται κανονικά από το admin API. | `[]` | — |
| `ZOHO_VERIFY_FOLDERS_ON_BOOT` | `true` → το readiness επικυρώνει ότι το inbox **και** ό,τι folder id χρησιμοποιεί το ενεργό disposition υπάρχουν όντως (D15, D16, D24)· ανύπαρκτο ID ή αποτυχία δικτύου δίνει `503` και παύση, όχι crash (D18). | `true` | — |

`βλ. disposition` σημαίνει: όχι πια στατικά υποχρεωτικό (D24) — το readiness
απαιτεί ό,τι ζητά το αντίστοιχο `ZOHO_MAIL_*_DISPOSITION` και τίποτα άλλο.
Με την προεπιλογή `move` σε όλα, η συμπεριφορά είναι ίδια με πριν: **και τα
τρία** folder IDs χρειάζονται.

### Zoho Desk — IDs

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `ZOHO_DESK_ORG_ID` | Το organization· μπαίνει ως header σε **κάθε** κλήση Desk. Σήμερα το demo org (D14). | — | **ναι** |
| `ZOHO_DESK_DEFAULT_DEPARTMENT_ID` | Το department του ticket όταν **δεν** έχει οριστεί λίστα τμημάτων. Με κενή `ZOHO_DESK_DEPARTMENTS` παίρνει κάθε ticket (D3/D20). | — | **ναι** |
| `ZOHO_DESK_DEPARTMENTS` | JSON λίστα από `{key, label, description, zohoDepartmentId}`. Μη κενή σημαίνει ότι το τμήμα το επιλέγει το LLM (D20). Ρυθμίζεται κανονικά από το admin API — το env υπάρχει για ομοιομορφία (D17). | `[]` | — |
| `ZOHO_DESK_PRIORITIES` | JSON λίστα από `{key, label, description, zohoPriority}` (D31). Μη κενή σημαίνει ότι το μοντέλο διαλέγει ανάμεσα σε **αυτά** τα `key` και το `act` τα μεταφράζει στην τιμή του picklist. Κενή σημαίνει `Normal`/`Medium`/`High` αυτούσια (D13) — δες «Αντιστοίχιση προτεραιοτήτων» στο setup. | `[]` | — |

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
| `LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD` | Ελάχιστο `skippedRuleConfidence` για να ισχύσει η έκβαση ενός κανόνα τακτοποίησης SKIPPED αντί της προεπιλογής, όταν υπάρχει λίστα κανόνων (D28). Κάτω από αυτό (ή `skippedRule: none`) → η προεπιλεγμένη έκβαση των SKIPPED, **όχι** `NEEDS_REVIEW`. | `0.7` | — |
| `LLM_CIRCUIT_BREAKER_FAILURES` | Συνεχόμενες αποτυχίες πριν ανοίξει το κύκλωμα. | `5` | — |
| `LLM_CIRCUIT_BREAKER_COOLDOWN_MS` | Πόσο μένει ανοιχτό πριν επιτραπεί **μία** δοκιμαστική κλήση (10 λεπτά). | `600000` | — |

### Pipeline

| Μεταβλητή | Τι κάνει | Default | Υποχρ. |
|---|---|---|:--:|
| `SHADOW_MODE` | `true` → καμία εγγραφή προς Desk/Mail. Η pipeline τρέχει ολόκληρη και το report γεμίζει. | `true` | — |
| `DESK_WRITES_ENABLED` | `false` → καμία εγγραφή προς **Zoho Desk**· ετικέτες, φάκελοι και κανόνες του Mail τρέχουν κανονικά (D29). Το τρίτο σκαλί ανάμεσα σε shadow και πλήρη λειτουργία — δες «Shadow mode και τα τρία σκαλιά λειτουργίας». Σε shadow mode είναι αδιάφορο. | `true` | — |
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
pnpm dev                            # api (:3000) + web (:3001), watch mode
pnpm build                          # shared (tsc) → api (nest) → web (nuxt)
pnpm typecheck                      # tsc --noEmit στο api, vue-tsc στο web
pnpm start:dev                      # μόνο το api, watch mode
pnpm start:prod                     # το api από το build (:3000) — μετά από pnpm build
HOST=127.0.0.1 PORT=3001 pnpm --filter @auto-tickets/web preview   # το web (:3001)

pnpm test                           # 2037 unit tests του api (jest, apps/api/src/**/*.spec.ts)
pnpm test:watch                     # watch — προτίμησέ το στον κύκλο TDD
pnpm test -- path/to/x.spec.ts      # ένα αρχείο (μονοπάτι σχετικό με apps/api)
pnpm test:cov                       # coverage
pnpm test:e2e                       # 131 e2e (apps/api/test/jest-e2e.json, *.e2e-spec.ts)
pnpm test:web                       # 404 tests του UI (vitest, apps/web/app/**/*.spec.ts)
pnpm test:scripts                   # 73 tests για τα helpers του scripts/ (node:test)

pnpm lint                           # eslint --fix (apps/api)
pnpm format                         # prettier (apps/api)

pnpm zoho:discover                  # IDs + snapshot στο .zoho-discovery/
pnpm zoho:discover --exchange-code <code> --service MAIL|DESK
pnpm zoho:discover --create-folders
pnpm smoke                          # έλεγχος admin API σε ζωντανό instance

pnpm infra:up                       # mongo + redis (docker compose)
pnpm infra:ps                       # κατάσταση — πρέπει να λένε "healthy"
pnpm infra:logs                     # τα τελευταία 50 log lines και των δύο
pnpm infra:down                     # σταμάτημα
```

Το `pnpm test` **δεν** καλύπτει το `apps/web`, και το `pnpm test:web` δεν
καλύπτει το api. Πριν από ένα merge τρέχουν και τα δύο.

## Endpoints

Όλα στο api (`:3000`). Το UI δεν τα καλεί απευθείας: περνά από το `/api/**` του
Nuxt, που προσθέτει το bearer token (D22) — π.χ. `/api/admin/messages`.

### Υγεία και μετρικές

| Endpoint | Auth | Τι επιστρέφει |
|---|---|---|
| `GET /health` | — | **Liveness**: Mongo + Redis. 503 με `error.<component>` σε αποτυχία. |
| `GET /health/ready` | — | **Readiness**: τα παραπάνω, ζωντανός BullMQ worker (`triage_worker`) **και** ρυθμισμένο σύστημα (`settings`). |
| `GET /metrics` | bearer (αν `METRICS_REQUIRE_AUTH=true`) | Prometheus text format. |

### Read-model του UI (D23)

| Endpoint | Auth | Τι επιστρέφει |
|---|---|---|
| `GET /admin/messages` | bearer | Λίστα μηνυμάτων. Φίλτρα: `status`, `decisionPath`, `reason` (ο λόγος της απόφασης, D37), `q` (θέμα/αποστολέας), `from`, `to`, `page`, `pageSize`. Σελιδοποίηση server-side· άκυρη παράμετρος → `422` με το όνομά της. |
| `GET /admin/messages/:zohoMessageId` | bearer | Η λεπτομέρεια ενός μηνύματος μαζί με το `classification_audit` του. `404` αν δεν υπάρχει. |
| `GET /admin/stats?hours=N` | bearer | Aggregates ανά status και decision path για τις τελευταίες `N` ώρες. |
| `GET /admin/shadow-report?from=&to=` | bearer | Η αναφορά shadow mode (JSON). Χωρίς παραμέτρους: τελευταίο 24ωρο. |

### Ενέργειες χειριστή (D33)

Η ρητή εξαίρεση στο read-only του D23 — μόνο πάνω σε μήνυμα με status
`NEEDS_REVIEW`, δες «Πώς αδειάζει η ουρά review» πιο πάνω.

| Endpoint | Auth | Τι κάνει |
|---|---|---|
| `POST /admin/messages/:zohoMessageId/actions/dismiss` | bearer | Κλείνει το μήνυμα ως `SKIPPED` και εφαρμόζει το disposition των SKIPPED. `422` σε `SHADOW_MODE`, `409`/`404` στη μετάβαση. |
| `POST /admin/messages/:zohoMessageId/actions/approve` | bearer | Δημιουργεί το ticket· σώμα προαιρετικό με διορθώσεις (`category`, `departmentKey`, `priorityKey`, `subjectOverride`). `422` σε `SHADOW_MODE`/`DESK_WRITES_DISABLED`/αίτημα ελλιπές ή με άγνωστο `key`, `502` σε αποτυχία Mail/Desk (rollback σε `NEEDS_REVIEW`), `409`/`404` στη μετάβαση. |
| `POST /admin/messages/:zohoMessageId/actions/rerun` | bearer | Ξαναμπάζει το μήνυμα στην ουρά για πλήρες πέρασμα με φρέσκια κρίση LLM. `409`/`404` στη μετάβαση· αποτυχία της ουράς απαντά `200` με `outcome: FAILED`. |

### Replay lab (D34)

Δες «Replay lab» πιο πάνω για τι απαντούν στην πράξη — εδώ μόνο το σχήμα.
Κάθε validation failure απαντά `422` με `{statusCode, message, errors?:
[{param, message}]}`.

| Endpoint | Auth | Τι κάνει |
|---|---|---|
| `POST /admin/replay/preview` | bearer | Προεπισκόπηση κόστους — καμία εγγραφή, καμία κλήση στο μοντέλο. `200`, όχι `201`. |
| `POST /admin/replay` | bearer | Δημιουργεί και ξεκινά ένα run. `409` αν υπάρχει ήδη run σε `PENDING`/`RUNNING` (με `activeRunId`), `422` αν το corpus βγει κενό ή το candidate μοντέλο δεν έχει `structured_outputs`. |
| `GET /admin/replay` | bearer | Λίστα runs, σελιδοποιημένη, νεότερο πρώτα. |
| `GET /admin/replay/:id` | bearer | Λεπτομέρεια ενός run: φίλτρα, candidate config, κατάσταση, μετρητές. `404` αν δεν υπάρχει. |
| `GET /admin/replay/:id/results?changed=&page=&pageSize=` | bearer | Diff ανά μήνυμα, σελιδοποιημένο. Ποτέ `sentPrompt` στην απάντηση — μόνο `auditId`/`zohoMessageId` ως σύνδεσμος προς τη λεπτομέρεια triage. |

### Ρυθμίσεις και discovery

| Endpoint | Auth | Τι επιστρέφει |
|---|---|---|
| `GET /admin/settings` | bearer | Οι τρέχουσες λειτουργικές ρυθμίσεις και η κατάσταση readiness. |
| `GET /admin/settings/schema` | bearer | Το schema από το οποίο **παράγεται** η φόρμα του UI. |
| `GET /admin/settings/history?limit=N` | bearer | Το ιστορικό αλλαγών, με το τι άλλαξε σε κάθε εγγραφή. |
| `PUT /admin/settings` | bearer | Αποθήκευση. `400` σε λάθος τύπο ή εύρος, `409` σε ταυτόχρονη αλλαγή (`expectedVersion`), και `422` όταν η τιμή δείχνει σε ανύπαρκτο φάκελο/org/department/μοντέλο (D19), όταν λείπει ό,τι ζητά το disposition — φάκελος/ετικέτα (`DISPOSITION_TARGET_MISSING`, D24) — **ή** όταν ένα `zohoPriority` δεν ανήκει στο picklist του org (`PRIORITY_NOT_IN_ORG`, D31). |
| `GET /admin/discovery/mail/accounts` | bearer | Ζωντανά από το Zoho: λογαριασμοί… |
| `GET /admin/discovery/mail/folders` | bearer | …φάκελοι… |
| `GET /admin/discovery/mail/labels?accountId=` | bearer | …ετικέτες. Χρειάζεται το scope `ZohoMail.tags.READ` στο Mail token (D24, ζωντανά επιβεβαιωμένο) — χωρίς αυτό απαντά `502`, δες «Ρύθμιση disposition ανά έκβαση» στο setup. |
| `GET /admin/discovery/desk/organizations` | bearer | …organizations του Desk… |
| `GET /admin/discovery/desk/departments?orgId=` | bearer | …τμήματα ενός org… |
| `GET /admin/discovery/desk/priorities?orgId=` | bearer | …οι επιτρεπτές τιμές του picklist `priority` του org (D31), από το `organizationFields?module=tickets`. Χρειάζεται το scope `Desk.settings.READ` — χωρίς αυτό η φόρμα πέφτει σε ελεύθερο κείμενο, η ρύθμιση δεν κλειδώνει. |
| `GET /admin/discovery/llm/models` | bearer | …και μοντέλα OpenRouter με το `supportsStructuredOutputs` τους. |

## Δομή του κώδικα

Αναλυτικό δέντρο αρχείων και service interfaces: [`plan/ARCHITECTURE.md`](plan/ARCHITECTURE.md).
Οι κλειδωμένες αποφάσεις (D1–D23) και το γιατί τους: [`plan/DECISIONS.md`](plan/DECISIONS.md).
Μία σελίδα σύνοψης όλων: [`plan/ADR.md`](plan/ADR.md).

Οι πέντε αρχές που δεν παραβιάζονται πουθενά (τα μονοπάτια είναι μέσα στο
`apps/api/src/`):

- `processing/` **ορχηστρώνει** — δεν ξέρει λεπτομέρειες Zoho.
- `zoho/*` clients είναι **χαζοί HTTP wrappers** — καμία business logic.
- `classification/` είναι **pure** — normalized input → decision, κανένα I/O.
- Η πηγή αλήθειας είναι το **Mongo**, όχι ο φάκελος email.
- Το `apps/web` δεν ξέρει καμία ρύθμιση με το όνομά της: η φόρμα παράγεται από
  το `GET /admin/settings/schema`. Νέα ρύθμιση στο api εμφανίζεται στο UI μόνη
  της.

Το συμβόλαιο ανάμεσα στα δύο apps ζει στο `packages/shared` (D21) — statuses,
decision paths, categories, DTOs. Αλλαγή εκεί σπάει **compile**, όχι runtime.

Επιπλέον: κάθε log line φέρει `zohoMessageId` ως correlation id, και **ποτέ
περιεχόμενο email στα logs** — μόνο IDs, decisions και μετρικές.

## Διάγνωση προβλημάτων

Ένα section ανά σενάριο, με συμπτώματα → διάγνωση → ενέργεια:
[`docs/RUNBOOK.md`](docs/RUNBOOK.md).

Εκεί βρίσκεται και η ενότητα **[Τι δεν κάνει το service](docs/RUNBOOK.md#τι-δεν-κάνει-το-service)**
— διάβασέ την πριν σχεδιάσεις κάτι πάνω του.
