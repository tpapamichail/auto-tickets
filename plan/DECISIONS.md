# Κλειδωμένες αποφάσεις

Οι αποφάσεις που παρεκκλίνουν από το αρχικό meta-prompt ή που συμπληρώνουν
τα `<<FILL>>` του. Κάθε task file παραπέμπει εδώ αντί να τις επαναλαμβάνει.

## D1 — Region: `.com` (US)

```
accounts.zoho.com   mail.zoho.com   desk.zoho.com
```
Ποτέ hardcoded — πάντα από `ZOHO_*_BASE_URL`.

## D2 — Ένας Self Client, δύο refresh tokens

Το Zoho επιτρέπει **έναν** Self Client ανά λογαριασμό → ένα ζεύγος
`client_id` / `client_secret`.

Από τον ίδιο client γίνονται **δύο ξεχωριστά *Generate Code***, ένα ανά
service. Κάθε code ανταλλάσσεται με δικό του refresh token:

**Mail scopes**
```
ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.folders.CREATE,ZohoMail.messages.READ,ZohoMail.messages.UPDATE
```
> `folders.CREATE` χρειάζεται μόνο για το `scripts/zoho-discover.mjs --create-folders`
> (δες D15). Το ίδιο το app δεν δημιουργεί ποτέ φακέλους.
**Desk scopes**
```
Desk.basic.READ,Desk.search.READ,Desk.tickets.READ,Desk.tickets.CREATE,Desk.tickets.UPDATE,Desk.contacts.READ,Desk.contacts.CREATE
```

Γιατί όχι ένα κοινό token με όλα τα scopes μαζί: τα mixed-service scopes σε
ένα code είναι προβληματικά στο Zoho, και ο διαχωρισμός επιτρέπει ανάκληση
του ενός χωρίς να πέσει το άλλο.

Συνέπεια στο data model: το `oauth_tokens` κρατά **δύο** εγγραφές με
`service: 'MAIL' | 'DESK'` (όπως η αρχική προδιαγραφή). Ο TokenManager
κρατά **ανά service** cache, mutex και προληπτικό refresh — δύο ανεξάρτητα
access tokens.

Ο refresh token του Zoho **δεν λήγει και δεν κάνει rotation** → και τα δύο
μένουν σε env, δεν αποθηκεύονται στη Mongo. Στη Mongo πάνε μόνο τα access
tokens, κρυπτογραφημένα.

> **Παγίδα:** το *Generate Code* δίνει **authorization code**, όχι refresh
> token. Έχουν την ίδια μορφή (`1000.xxx.yyy`), αλλά το code είναι μιας χρήσης
> και λήγει σε λεπτά. Αν μπει αυτούσιο στο `.env`, το refresh αποτυγχάνει με
> `invalid_code`. Ανταλλαγή:
> ```
> pnpm zoho:discover --exchange-code <code> --service MAIL|DESK
> ```

## D3 — Ένα department → βγαίνει από το LLM schema

> **Αναιρέθηκε από τη [D20](#d20--το-department-επιστρέφει-στο-llm-schema-από-ρύθμιση).**
> Το `department` επέστρεψε στο schema όταν προστέθηκε δεύτερο τμήμα, ακριβώς
> όπως προέβλεπε η τελευταία παράγραφος εδώ. Ισχύει ακόμη ως η συμπεριφορά της
> **κενής** λίστας τμημάτων, που παραμένει η προεπιλογή.

Υπάρχει μόνο `Sales = 244829000001412044`. Ένα enum μιας τιμής δεν είναι
απόφαση, είναι θόρυβος που το μοντέλο μπορεί να αστοχήσει.

Το `department` **δεν** υπάρχει στο `ClassificationSchema`. Το ticket παίρνει
`ZOHO_DESK_DEFAULT_DEPARTMENT_ID` από config. Όταν προστεθεί δεύτερο
department, επανέρχεται στο schema.

## D4 — Το `category` γίνεται tag, όχι πεδίο ticket

Το `scripts/zoho-discover.mjs` έδειξε ότι το πεδίο **υπάρχει** ως picklist,
αλλά με τα εργοστασιακά defaults του Zoho:

```
category      General | Defects
subCategory   Sub General | Sub Defects
```

Δεν εμφανίζεται στη φόρμα δημιουργίας ticket (δεν είναι στο layout) και οι
τιμές του δεν λένε τίποτα για hosting. **Δεν το χρησιμοποιούμε.**

Το `category` παραμένει στο LLM output ως **δικό μας taxonomy**:
- γράφεται στο `classification_audit` (για ανάλυση όγκου ανά είδος)
- περνά στο ticket ως **tag**

Πλεονέκτημα: αλλαγή του taxonomy δεν απαιτεί παραμετροποίηση του Desk.

### Οι τιμές του enum (δόθηκαν 2026-07-27)

| slug | Τι καλύπτει |
|---|---|
| `hosting` | φιλοξενία, πόροι, μεταφορά site |
| `domains` | κατοχύρωση, ανανέωση, μεταφορά domain |
| `email` | λογαριασμοί email, ρυθμίσεις, deliverability |
| `ssl` | πιστοποιητικά, εγκατάσταση, ανανέωση |
| `website` | προβλήματα ιστοσελίδας, CMS, downtime |
| `billing` | τιμολόγηση, πληρωμές, συνδρομές |
| `technical` | τεχνικά που δεν εμπίπτουν αλλού |
| `other` | δεν ταιριάζει σε καμία κατηγορία |

Οι τιμές είναι τα αγγλικά slugs — αυτά γίνονται tag στο ticket. Οι
περιγραφές περνούν στο system prompt ώστε να ξέρει το μοντέλο τι σημαίνει
η καθεμία.

Επειδή το `category` είναι tag και όχι πεδίο του Desk, αλλαγή του taxonomy
είναι αλλαγή **ενός** enum στο `classification.schema.ts` + των περιγραφών
στο prompt. Καμία παραμετροποίηση στο Desk.

## D13 — `priority`: ευθυγράμμιση με το Desk

Το discovery έδειξε ότι το picklist του Desk δέχεται **μόνο**:
```
High | Medium | Normal
```
Η αρχική προδιαγραφή είχε `['Low', 'Medium', 'High', 'Urgent']` — δύο τιμές
που το Desk **απορρίπτει**. Θα έσκαγε στο πρώτο ticket με `Urgent`.

Το `ClassificationSchema.priority` γίνεται:
```ts
priority: z.enum(['Normal', 'Medium', 'High'])
```
Χωρίς μεταφραστικό στρώμα — ό,τι παράγει το LLM πάει αυτούσιο στο Desk.

## D14 — Χτίζουμε στο demo org, μεταφορά σε production στο τέλος

Υπάρχουν δύο Desk organizations:

| orgId | Όνομα | Κατάσταση |
|---|---|---|
| `660405058` | Pointer | **Production** — το token δεν έχει πρόσβαση (403) |
| `919565358` | pointergr1774953979901 | **Demo** — εδώ υλοποιούμε |

Departments στο demo: `Support` (default) `1320663000000006907`,
`Sales` `1320663000001412044`.

> Το `244829000001412044` που είχε δοθεί αρχικά ως Sales **δεν υπάρχει**.

Στη μετάβαση: νέο refresh token με πρόσβαση στο production org, `pnpm
zoho:discover --env-file .env.production`, και `--diff` των δύο snapshots για
να φανεί τι άλλαξε. **Κανένα ID δεν είναι hardcoded** — όλα από env.

## D15 — Οι φάκελοι εργασίας δημιουργούνται από το script

Ο λογαριασμός έχει 227 φακέλους αλλά κανέναν `Review`/`Processed`/`Skipped`.
Τους δημιουργεί το `scripts/zoho-discover.mjs --create-folders` (idempotent).

**Το ίδιο το app δεν δημιουργεί ποτέ φακέλους** — μόνο επικυρώνει στο boot ότι
τα `ZOHO_MAIL_*_FOLDER_ID` υπάρχουν.

> Ενημέρωση με το D16: οι φάκελοι εργασίας είναι πλέον **τρεις**, όχι δύο.

## D5 — Rule #4 αντιστρέφεται: `BLOCKED_DOMAINS`, όχι `TRUSTED_DOMAINS`

Ο rule engine γίνεται **καθαρά αρνητικός**: μόνο απορρίπτει και ταιριάζει
threads. **Κανένα ticket δεν δημιουργείται χωρίς κρίση LLM.**

| # | Συνθήκη | Απόφαση |
|---|---|---|
| 1 | Header `Auto-Submitted: auto-*` / `Precedence: bulk\|list` / `X-Autoreply` | `SKIP` |
| 2 | Sender ταιριάζει με `DROP_SENDERS` | `SKIP` |
| 3 | `zohoThreadId` υπάρχει στο `thread_ticket_map` | `APPEND_TO_TICKET` |
| 4 | Sender domain σε `BLOCKED_DOMAINS` (με subdomains) | `SKIP` |
| 5 | — | → LLM |

Τίμημα: το LLM γίνεται single point of failure για κάθε ticket. Καλύπτεται
από το circuit breaker → `NEEDS_REVIEW`, ποτέ σιωπηλή απόρριψη.

**Από πού έρχεται το `zohoThreadId`** (διόρθωση 2026-07-28): **όχι από το
Zoho.** Κανένα endpoint του Mail δεν επιστρέφει threadId — ούτε το
`messages/view`, ούτε το message details, και το `threadView=true`
απορρίπτεται με `EXTRA_PARAM_FOUND`. Το κλειδί παράγεται από τα RFC 5322
headers στο `fetch-content` stage, που ήδη κατεβάζει το `originalmessage` για
τον κανόνα #1: `References` (το **πρώτο** id, δηλαδή η ρίζα) → `In-Reply-To` →
`Message-ID` → το `messageId` του Zoho ως έσχατο fallback. Δες
`src/processing/thread-key.ts`.

Συνέπεια για το claim: το `processed_messages.zohoThreadId` είναι **κενό**
μέχρι το `finalize`, γιατί ο poller κάνει claim πριν κατέβουν τα headers.
Το fallback στο `messageId` κρατά κάθε μήνυμα χωρίς headers σε δικό του νήμα —
το χειρότερο γίνεται νέο ticket αντί για append, ποτέ συγχώνευση άσχετων
συζητήσεων.

## D6 — `containsCredentials` → tag μόνο

Tag `contains-credentials`. Το priority μένει αυτό που έκρινε το LLM.

## D7 — Headers μέσω `originalmessage`

Το `messages/view` και το `/content` **δεν** επιστρέφουν
`Auto-Submitted` / `Precedence` / `X-Autoreply`. Ο rule #1 απαιτεί
δεύτερη κλήση `GET /messages/{id}/originalmessage` (raw RFC822) και parsing
headers ανά μήνυμα.

Κόστος: +1 API call ανά email. Αξίζει — είναι ο μόνος deterministic τρόπος
να μη γεμίσει το Desk με out-of-office.

## D8 — Client-side watermark paging

Το `messages/view` δέχεται μόνο `start`/`limit`, **όχι** `receivedTime >`.
Το watermark + overlap 10' υλοποιείται client-side: paging φθίνουσα, stop
όταν περάσουμε το watermark.

Το `limit=50` είναι **page size**, όχι hard cap. Σε burst >50 emails/90s
χωρίς paging θα χάναμε μηνύματα — ακριβώς το false negative που αποφεύγουμε.
Όριο ασφαλείας: `POLL_MAX_PAGES`.

## D9 — Claim reaper

Αν το app πέσει ανάμεσα σε `insertOne(CLAIMED)` και enqueue, το μήνυμα μένει
`CLAIMED` για πάντα → σιωπηλά χαμένο αίτημα. Reaper ξανα-ενθέτει `CLAIMED`
παλαιότερα των `CLAIM_REAPER_STALE_MINUTES`.

## D10 — LLM μέσω OpenRouter, όχι Anthropic SDK

Αίτημα χρήστη: εύκολη εναλλαγή μοντέλων μέσω env var. OpenRouter =
OpenAI-compatible → χρησιμοποιούμε το `openai` SDK με custom `baseURL`.

Δύο συνέπειες:

1. **Structured output δεν είναι εγγυημένο.** Ζητάμε
   `response_format: {type:'json_schema', strict:true}`, αλλά μοντέλα που δεν
   το υποστηρίζουν **το αγνοούν σιωπηλά**. Το zod validation το πιάνει →
   `NEEDS_REVIEW` (τίποτα δεν χάνεται), αλλά θα το ανακαλύψεις όταν *όλα*
   πάνε σε review. Άμυνα: **boot check** στο `GET /api/v1/models` ότι το
   `OPENROUTER_MODEL` έχει `structured_outputs` στα `supported_parameters` →
   crash αν όχι.
2. **Χάνουμε το αυτόματο prompt caching.** Το system prompt είναι σταθερό και
   μεγάλο. Μέσω OpenRouter θέλει ρητό `cache_control` και μόνο σε μοντέλα που
   το υποστηρίζουν. Flag `OPENROUTER_ENABLE_PROMPT_CACHE`, default off.

Το `usage` (prompt/completion tokens) έρχεται κανονικά → το
`classification_audit` γεμίζει όπως προδιαγράφηκε.

## D11 — TypeScript strict

Το αρχικό scaffold είχε `strict` απών και `noImplicitAny: false`.
Γίνεται `"strict": true` (απαίτηση προδιαγραφής, ενότητα 2).

## D12 — Node 22.17.1 / pnpm 10.16.0

Από το υπάρχον περιβάλλον. Redis τοπικά στο `localhost:6380` — το 6379 στο host το κρατά ήδη άλλο
container (δες `docker-compose.yml`).

## D16 — Κάθε μήνυμα καταλήγει σε φάκελο· ο `SKIP` παίρνει δικό του

Μέχρι τώρα το `CREATE_TICKET`/`APPEND_TO_TICKET` δεν μετακινούσε το email
πουθενά — το σκεπτικό ήταν «υπάρχει ήδη αντίγραφο στο Desk, αρκεί». Αυτό
**εγκαταλείπεται**: το τίμημά του ήταν ότι το inbox μεγάλωνε για πάντα, χωρίς
ποτέ να αδειάζει, και δεν λειτουργούσε ως ουρά εργασίας — δεν υπήρχε οπτικός
τρόπος να δει κανείς τι έχει ήδη επεξεργαστεί το σύστημα.

Νέα αντιστοίχιση απόφασης → φάκελος:

| Απόφαση | Φάκελος | Μεταβλητή |
|---|---|---|
| `CREATE_TICKET` | Ticketed | `ZOHO_MAIL_TICKETED_FOLDER_ID` |
| `APPEND_TO_TICKET` | Ticketed | `ZOHO_MAIL_TICKETED_FOLDER_ID` |
| `SKIP` | Skipped | `ZOHO_MAIL_SKIPPED_FOLDER_ID` (**νέα**) |
| `NEEDS_REVIEW` | Review | `ZOHO_MAIL_REVIEW_FOLDER_ID` |

Ο φάκελος-προορισμός λέγεται **`Ticketed`**, όχι `Processed`. Το `Processed`
περιέγραφε μια *ενέργεια* του συστήματος, ενώ τα αδέλφια του — `Skipped`,
`Review` — περιγράφουν *εκβάσεις*· και κυριολεκτικά τα skipped και τα review
μηνύματα είναι κι αυτά «processed» (το σύστημα τα έχει ήδη χειριστεί), οπότε
το όνομα δεν ξεχώριζε τίποτα. Το `Ticketed` ταυτίζεται επιπλέον **ακριβώς** με
την τιμή `TICKETED` του `ProcessedMessageStatus`, ώστε status στη Mongo και
φάκελος στο Zoho να λένε το ίδιο πράγμα με το ίδιο όνομα:

| status στη Mongo | φάκελος |
|---|---|
| `TICKETED` | `/Ticketed` |
| `SKIPPED` | `/Skipped` |
| `NEEDS_REVIEW` | `/Review` |

Όφελος της μετονομασίας: επειδή ο `Ticketed` είναι φάκελος που δεν υπήρχε πριν,
δεν ξαναχρησιμοποιεί όνομα που είχε ήδη άλλη σημασία — άρα δεν υπάρχει
διφορούμενο να τεκμηριωθεί. Ο παλιός φάκελος `Processed` μένει ανέπαφος στον
λογαριασμό ως αρχείο της προηγούμενης εποχής· το script δεν τον διαχειρίζεται
πια, και δεν χρειάζεται καμία προειδοποίηση ότι άλλαξε νόημα.

Ο `SKIP` αποκτά δικό του φάκελο αντί να μοιράζεται τον `Ticketed`, ώστε ένας
agent να μπορεί να ξεχωρίσει με μια ματιά «έγινε ticket» από «απορρίφθηκε ως
θόρυβο» χωρίς να ανοίξει το Desk.

Ο φάκελος `Skipped` δημιουργείται από το `scripts/zoho-discover.mjs
--create-folders` (D15) — **το app δεν δημιουργεί ποτέ φακέλους**, μόνο
επικυρώνει στο boot ότι το `ZOHO_MAIL_SKIPPED_FOLDER_ID` υπάρχει, όπως και τα
άλλα τρία `ZOHO_MAIL_*_FOLDER_ID`.

Τίμημα: ένα ακόμη folder ID στο env και στο boot check.

## D17 — Οι λειτουργικές ρυθμίσεις φεύγουν από το `.env` και πάνε στη Mongo

Το `.env` έχει 47 μεταβλητές. Οι μισές είναι *λειτουργικές αποφάσεις* —
ποιο μοντέλο, ποια κατώφλια, ποιοι φάκελοι, ποια blocked domains — και όχι
ρυθμίσεις υποδομής. Αλλαγή οποιασδήποτε από αυτές απαιτεί σήμερα πρόσβαση
στο filesystem του server και restart, ενώ η ανακάλυψη των τιμών τους
(folder IDs, org, department, μοντέλα) απαιτεί χειροκίνητο τρέξιμο script.
Αυτό είναι ασύμβατο με τη διαχείριση από UI, που είναι ο επόμενος στόχος.

### Οι ρυθμίσεις χωρίζονται σε δύο κατηγορίες, με σαφές κριτήριο

Το κριτήριο είναι **αν η τιμή χρειάζεται για να σηκωθεί η εφαρμογή**, όχι
αν είναι ευαίσθητη.

**Bootstrap — μένουν στο `.env`, διαβάζονται μόνο από `AppConfigService`:**

| Ομάδα | Μεταβλητές | Γιατί |
|---|---|---|
| Runtime | `NODE_ENV` `PORT` `LOG_LEVEL` | προηγούνται κάθε I/O |
| Υποδομή | `MONGO_URI` `REDIS_*` | δεν διαβάζεις από τη βάση τη διεύθυνση της βάσης |
| Κρυπτογραφία | `TOKEN_ENCRYPTION_KEY` | δεν ζει μέσα σε αυτά που κρυπτογραφεί |
| Secrets | `ZOHO_CLIENT_ID/SECRET` `ZOHO_*_REFRESH_TOKEN` `OPENROUTER_API_KEY` `ADMIN_BEARER_TOKEN` | δες «Γιατί όχι τα secrets» |
| Region | `ZOHO_*_BASE_URL` `OPENROUTER_BASE_URL` | αλλάζουν μόνο σε μετάβαση region, που είναι redeploy (D1) |
| Transport | `ZOHO_HTTP_TIMEOUT_MS` `OPENROUTER_TIMEOUT_MS` `OPENROUTER_MAX_RETRIES` | περνούν στην κατασκευή των HTTP clients |
| Worker | `QUEUE_CONCURRENCY` | δες «Η εξαίρεση» |

**Λειτουργικές — πάνε στη Mongo, διαβάζονται μόνο από `SettingsService`:**

`ZOHO_MAIL_ACCOUNT_ID`, τα τέσσερα `ZOHO_MAIL_*_FOLDER_ID`,
`ZOHO_VERIFY_FOLDERS_ON_BOOT`, `ZOHO_DESK_ORG_ID`,
`ZOHO_DESK_DEFAULT_DEPARTMENT_ID`, `OPENROUTER_MODEL`, `OPENROUTER_APP_URL`,
`OPENROUTER_APP_TITLE`, `OPENROUTER_VERIFY_MODEL_ON_BOOT`,
`OPENROUTER_ENABLE_PROMPT_CACHE`, τα τέσσερα `LLM_*`, `SHADOW_MODE`,
`POLLER_ENABLED`, τα τέσσερα `POLL_*`, τα δύο `CLAIM_REAPER_*`,
`MAX_CONTENT_CHARS`, `BLOCKED_DOMAINS`, `DROP_SENDERS`,
`METRICS_REQUIRE_AUTH`.

### Γιατί όχι τα secrets σε αυτή τη φάση

Τεχνικά μπορούν: το `TokenCipher` (AES-256-GCM) και το `oauth_tokens`
υπάρχουν ήδη και η ίδια μηχανική δουλεύει. Δεν μπαίνουν επειδή σέρνουν μαζί
τους ένα δεύτερο πρόβλημα — authentication για το UI που θα τα επεξεργάζεται,
write-only πεδία, και key rotation — και καθένα από αυτά είναι δική του
απόφαση. Ο διαχωρισμός bootstrap/λειτουργικών που ορίζεται εδώ **δεν
προδικάζει** τη μετακίνησή τους: όταν γίνει, αλλάζει η στήλη «Secrets» του
πίνακα και τίποτα άλλο.

Άμεση συνέπεια: το «Σύνδεση με Zoho» από το UI, που θα καταργούσε το
`--exchange-code` και την παγίδα code-vs-refresh-token του D2, **δεν** γίνεται
ακόμη.

### Η εξαίρεση: `QUEUE_CONCURRENCY`

Ο worker του BullMQ παίρνει το `concurrency` στην **κατασκευή** του. Αλλαγή
runtime θα απαιτούσε τερματισμό και επανεκκίνηση του worker με ενεργά jobs
στη μέση — ακριβώς το σενάριο που ο graceful shutdown υπάρχει για να
αποτρέψει. Μένει bootstrap· η αλλαγή του απαιτεί restart και το UI θα το
δηλώνει ρητά.

### Πηγή αλήθειας και fallback

Η ανάγνωση είναι **Mongo → env → default**, με αυτή τη σειρά. Το `.env`
παραμένει έγκυρη πηγή για κάθε λειτουργική ρύθμιση που δεν έχει ακόμη
γραφτεί στη βάση.

Αυτό δεν είναι μεταβατικό tech debt, είναι μόνιμο: επιτρέπει σε ένα
περιβάλλον να σηκωθεί πλήρως ρυθμισμένο χωρίς κανένα γράψιμο στη βάση, κάνει
τη μετάβαση μη-καταστροφική (καμία υπάρχουσα εγκατάσταση δεν σπάει τη μέρα
του deploy), και κρατά τα e2e tests ικανά να ορίσουν ρυθμίσεις χωρίς Mongo.

Το `settings.schema.ts` γίνεται η **μοναδική** πηγή αλήθειας για τις
λειτουργικές: από αυτό παράγονται το validation του API, οι default τιμές,
το mapping προς τα ονόματα env, και τα metadata της φόρμας (label, τύπος
control, βοήθεια). Δύο ξεχωριστοί ορισμοί — ένας για το backend και ένας για
το UI — θα απέκλιναν.

### Διάδοση: TTL cache 30 δευτερολέπτων

Ο `SettingsService` κρατά cached snapshot που λήγει στα 30''. Δεν υπάρχει
pub/sub. Ο poller τρέχει κάθε 90'', οπότε η καθυστέρηση διάδοσης είναι
μικρότερη από έναν κύκλο — και το κόστος ενός subscriber connection με τα
tests του δεν δικαιολογείται από το κέρδος.

### Ένα snapshot ανά job

Το config ήταν μέχρι τώρα σταθερό για όλη τη ζωή της διεργασίας· στη βάση
αλλάζει runtime. Χωρίς μέτρο, ένα μήνυμα μπορεί να περάσει το `llm` stage με
το παλιό threshold και το `act` stage με το νέο — μια ταξινόμηση που δεν
αντιστοιχεί σε καμία ρύθμιση που υπήρξε ποτέ.

Γι' αυτό η `TriagePipeline` παίρνει **ένα** immutable snapshot στην αρχή κάθε
job και το περνά στο `PipelineContext`. Τα stages διαβάζουν από εκεί, **ποτέ**
από τον `SettingsService` απευθείας. Το `settingsVersion` γράφεται στο
`classification_audit` δίπλα στο `PROMPT_VERSION`, ώστε κάθε απόφαση να είναι
αναπαραγώγιμη.

### Ιστορικό αλλαγών

Κάθε εγγραφή αυξάνει το `version` και αφήνει εγγραφή στο `settings_history`
(ποιος, πότε, ποια πεδία, από τι σε τι). Μια αλλαγή σε threshold ή folder ID
αλλάζει τη συμπεριφορά του συστήματος σε παραγωγή· χωρίς ιστορικό δεν
εξηγείται ποτέ γιατί ένα email κατέληξε αλλού. Τα secrets δεν περνούν ποτέ
από εδώ — δεν είναι στη βάση εξ ορισμού.

## D18 — Το boot δεν κρασάρει πια· η εφαρμογή σηκώνεται αρύθμιστη

Το D10 (`OPENROUTER_VERIFY_MODEL_ON_BOOT`) και το D15
(`ZOHO_VERIFY_FOLDERS_ON_BOOT`) επιβάλλουν crash στο boot όταν το μοντέλο δεν
υποστηρίζει `structured_outputs` ή όταν λείπει φάκελος. Με τις ρυθμίσεις στη
βάση αυτό γίνεται deadlock: η εφαρμογή δεν σηκώνεται για να σερβίρει το UI
που θα διόρθωνε τη ρύθμιση που την εμποδίζει να σηκωθεί.

**Οι έλεγχοι δεν καταργούνται — μετακινούνται σε δύο σημεία:**

1. **Πριν την αποθήκευση.** Το `PUT /admin/settings` επικυρώνει ό,τι
   επικύρωνε το boot: ότι τα folder IDs υπάρχουν στον λογαριασμό, ότι το
   μοντέλο έχει `structured_outputs`, ότι το department ανήκει στο org. Άκυρη
   ρύθμιση **δεν γράφεται**. Αυτό είναι αυστηρότερο από πριν: το λάθος
   πιάνεται τη στιγμή που γίνεται, με μήνυμα στη φόρμα, αντί για stack trace
   στο επόμενο restart.
2. **Στο readiness.** Το `/health/ready` επαναλαμβάνει τους ελέγχους και
   επιστρέφει `503` με τη λίστα των ελλείψεων όσο το σύστημα δεν είναι
   ρυθμισμένο.

**Κατάσταση `UNCONFIGURED`.** Όσο λείπει έστω μία υποχρεωτική λειτουργική
ρύθμιση, ο poller δεν σαρώνει και ο worker δεν καταναλώνει jobs. Η διαφορά
από το `POLLER_ENABLED=false` είναι ότι η παύση εδώ **δεν είναι επιλογή του
χρήστη αλλά συνέπεια κατάστασης**, και αίρεται μόνη της μόλις συμπληρωθούν οι
ρυθμίσεις — χωρίς restart.

Τα `/health`, `/metrics` και όλα τα `/admin/*` δουλεύουν κανονικά σε αυτή την
κατάσταση· αλλιώς δεν θα υπήρχε τρόπος να διαγνωστεί ή να διορθωθεί.

Τίμημα: χάνεται το fail-fast. Ένα λάθος deployment δεν σκάει πια θορυβωδώς
στο boot αλλά στέκεται σιωπηλά χωρίς να επεξεργάζεται email. Αντίμετρο: το
`/health/ready` γυρίζει `503` με ρητή αιτία (ό,τι θα κοίταζε ένας
orchestrator ούτως ή άλλως), και η κατάσταση εκτίθεται ως metric ώστε να
σηκώνει alert.

## D19 — Κανόνες του validation πριν την αποθήκευση (T31)

Τέσσερις αποφάσεις που προέκυψαν κατά την υλοποίηση του admin API και δεν
ήταν προφανείς από τα D17/D18.

### Οι έλεγχοι τρέχουν μόνο όταν μπορούν να τρέξουν

Ένας σημασιολογικός έλεγχος εκτελείται **μόνο** αν το PUT αγγίζει τη σχετική
ομάδα ρυθμίσεων **και** το υποψήφιο snapshot έχει όλες τις τιμές που χρειάζεται.

Χωρίς αυτό, ένα αρύθμιστο σύστημα (D18) δεν θα μπορούσε να ρυθμιστεί με
**καμία** σειρά: το πρώτο PUT με τον λογαριασμό θα απορριπτόταν επειδή λείπουν
ακόμη οι φάκελοι, και το πρώτο PUT με τους φακέλους επειδή λείπει ο
λογαριασμός.

### Μπλοκάρει μόνο το βέβαιο «όχι»

| Αποτέλεσμα ελέγχου | Ενέργεια |
|---|---|
| `missing` / `unsupported` — η υπηρεσία απάντησε και είπε όχι | `422`, δεν γράφεται |
| `unreachable` — δεν πήραμε απάντηση | warn, **γράφεται**, το `/health/ready` το αναφέρει |

Το μπλοκάρισμα στο `unreachable` θα ξαναέφτιαχνε το αδιέξοδο του D18 από άλλη
πόρτα: με λάθος `zohoMailAccountId` **κάθε** κλήση Mail αποτυγχάνει, άρα ο
διορθωμένος λογαριασμός δεν θα μπορούσε ποτέ να αποθηκευτεί.

### Το υποψήφιο snapshot, όχι το αποθηκευμένο

Κάθε έλεγχος τρέχει πάνω στις **προτεινόμενες** τιμές συγχωνευμένες με τις
τρέχουσες. Ένα PUT που αλλάζει ταυτόχρονα:

- org **και** department → το department επικυρώνεται ως προς το **νέο** org
- λογαριασμό **και** φακέλους → οι φάκελοι επικυρώνονται στον **νέο** λογαριασμό

Αλλιώς περνά ρύθμιση που θα σκάσει στο πρώτο ticket, με έλεγχο που φαινομενικά
πέρασε.

### Καμία χρήση `settingsSchema.partial()`

Το `.partial()` του zod v4 **εφαρμόζει τα `.default()` και στα απόντα κλειδιά**.
Ένα PUT που αλλάζει μόνο το `shadowMode` θα επέστρεφε ~20 defaults, και το
`save()` θα τα έγραφε στη βάση ως ρητά ορισμένες τιμές — σβήνοντας σιωπηλά ό,τι
έδινε το `.env` και παγώνοντας τις μελλοντικές αλλαγές default. Ευθεία
παραβίαση του D17.

Η επικύρωση γίνεται **ανά κλειδί**, μόνο για τα κλειδιά που στάλθηκαν.
Επιβεβαιώθηκε πειραματικά πριν γραφτεί ο κώδικας.

## D20 — Το `department` επιστρέφει στο LLM schema, από ρύθμιση

**Αναιρεί τη D3.** Η D3 έβγαλε το `department` από το `ClassificationSchema`
γιατί υπήρχε ένα μόνο τμήμα: «ένα enum μιας τιμής δεν είναι απόφαση, είναι
θόρυβος». Η ίδια πρόβλεπε την επιστροφή του όταν προστεθεί δεύτερο. Η εταιρεία
έχει πωλήσεις **και** τεχνικό τμήμα, και όλα τα tickets κατέληγαν στο ένα.

### Η λίστα είναι δεδομένα, όχι κώδικας

Νέα ρύθμιση `zohoDeskDepartments` — λίστα από
`{ key, label, description, zohoDepartmentId }`. Τα τμήματα αλλάζουν χωρίς
deploy, όπως αλλάζουν τα folder IDs και τα κατώφλια.

Το `category` (D4) μένει δικό μας taxonomy 8 σταθερών τιμών **στον κώδικα**,
γιατί ορίζει το λεξιλόγιο με το οποίο σκεφτόμαστε τα αιτήματα. Το τμήμα είναι
οργανόγραμμα πελάτη — αλλάζει χωρίς να αλλάξει τίποτα δικό μας.

### Το μοντέλο βλέπει `key`, ποτέ Zoho ID

Στο prompt και στο enum μπαίνουν μόνο τα `key` με τις περιγραφές τους. Ένα ID
18 ψηφίων δεν φέρει νόημα για το μοντέλο, προσκαλεί παραίσθηση, και αλλάζει
στη μετάβαση demo → production (D14) ενώ το slug όχι. Η μετάφραση
`key` → `zohoDepartmentId` γίνεται deterministic στο `act` stage.

### Κενή λίστα σημαίνει «όπως πριν»

Default `[]`, `required: false`. Τότε το schema και το prompt είναι ό,τι ήταν
πριν, χωρίς κανένα πεδίο τμήματος, και το ticket παίρνει το
`zohoDeskDefaultDepartmentId`. Το feature είναι opt-in: κανένα υπάρχον
περιβάλλον δεν αλλάζει συμπεριφορά και κανένα δεν γίνεται `UNCONFIGURED` στο
πρώτο boot.

### Η αβεβαιότητα είναι ξεχωριστό μέγεθος

Το μοντέλο επιστρέφει `departmentConfidence` δίπλα στο `department`, και το
`llmDepartmentConfidenceThreshold` (default `0.7`) το κρίνει — ίδιο μοτίβο με
τα δύο υπάρχοντα κατώφλια, ίδια fail-safe συμπεριφορά όταν το κατώφλι λείπει
ή είναι άκυρο.

Χαμηλότερο από το `0.75` του support: η λάθος διαλογή τμήματος διορθώνεται με
ένα κλικ, το χαμένο ticket όχι.

**Κάτω από το κατώφλι δεν δημιουργείται ticket.** Το μήνυμα πηγαίνει
`NEEDS_REVIEW/LOW_DEPARTMENT_CONFIDENCE` και στον φάκελο `/Review`, όπως κάθε
άλλη αμφιβολία. Δεν επιλέξαμε «ticket στο προεπιλεγμένο τμήμα με σημαία»: ένα
ticket στο λάθος τμήμα που κανείς δεν ξέρει ότι είναι λάθος είναι χειρότερο
από ένα ticket που περιμένει ανθρώπινο μάτι.

Ο λόγος κατατάσσεται ως κρίση του μοντέλου (`decisionPath: 'LLM'`), όχι ως
τεχνική αστοχία — δεν μπαίνει στα `FALLBACK_REASONS`.

### Το τίμημα: το caching prefix παύει να είναι καθολικά σταθερό

Το `SYSTEM_PROMPT` ήταν module-level string ακριβώς για να είναι cacheable
prefix (D10). Τώρα χτίζεται ανά κλήση και αλλάζει όταν αλλάξει η λίστα
τμημάτων — δηλαδή όταν το αποφασίσει άνθρωπος, όχι ανά email. Το
`OPENROUTER_ENABLE_PROMPT_CACHE` εξακολουθεί να έχει νόημα.

Η ουσιαστική εγγύηση δεν αλλάζει: η λίστα είναι **έμπιστη ρύθμιση** και
ταξιδεύει σε ξεχωριστή παράμετρο από το `PromptInput`, που είναι μη έμπιστα
δεδομένα email. Καμία συμβολοσειρά από email δεν φτάνει ποτέ στο system μέρος.

`PROMPT_VERSION` → `v2`, ώστε το `classification_audit` να ξεχωρίζει τα «πριν»
από τα «μετά».

### Ασύμβατο snapshot ίσον bug, όχι δεδομένα

Αν το `key` δεν αντιστοιχεί σε καμία γραμμή, το `act` stage πετά
`DepartmentMismatchError` και το pipeline το κάνει `NEEDS_REVIEW`. Στην πράξη
είναι αδύνατο: enum και λίστα βγαίνουν από το **ίδιο** immutable snapshot του
job (D17). Γι' αυτό το μήνυμα λέει ότι schema και ρύθμιση αποκλίνουν — είναι
δίχτυ για μελλοντική ρωγμή στη σύζευξη, όχι χειρισμός κακής εισόδου.

## D21 — Το repo γίνεται pnpm monorepo: `apps/api`, `apps/web`, `packages/shared`

Το UI (Φάση 10) ζει στο ίδιο repo με το backend. Δομή:

```
auto-tickets/
  pnpm-workspace.yaml
  package.json          # root scripts — delegation με --filter
  docker-compose.yml    # υποδομή, μένει στη ρίζα
  scripts/              # zoho-discover κ.λπ. — zero-dep, μένουν στη ρίζα
  apps/
    api/                # το υπάρχον NestJS, μετακινημένο αυτούσιο
    web/                # Nuxt + Nuxt UI + Pinia
  packages/
    shared/             # κοινοί τύποι του wire contract
```

Γιατί μαζί: το UI καταναλώνει αποκλειστικά το admin API· κάθε αλλαγή στο
συμβόλαιο (settings schema, statuses, DTOs) πρέπει να σπάει **compile**, όχι
να ανακαλύπτεται στο runtime. Το `packages/shared` κρατά τους τύπους του
wire contract και τα enums (statuses, categories, `DepartmentMapping`) —
τους καταναλώνουν και τα δύο apps ως workspace dependency.

Το `.env` πάει στο `apps/api/` — είναι bootstrap του backend (D17), όχι του
repo. Το `scripts/zoho-discover.mjs` μένει στη ρίζα: είναι pre-T01 εργαλείο
με μηδέν dependencies και δικό του `--env-file`.

**Το τίμημα:** μία εφάπαξ μετακίνηση που αγγίζει κάθε path (tsconfig, jest,
nest-cli, docs, εντολές). Γίνεται με `git mv` σε αποκλειστικό task (T40)
χωρίς καμία αλλαγή συμπεριφοράς, ώστε το diff να είναι καθαρά μηχανικό.

## D22 — UI: Nuxt SPA χωρίς δικό του authentication· το bearer token μένει στον Nitro proxy

Stack: **Nuxt 4** (`apps/web`), **Nuxt UI v4**, **Pinia** (`@pinia/nuxt`),
`ssr: false`. Είναι τοπικό εργαλείο ενός χειριστή — SSR δεν προσφέρει τίποτα
(κανένα SEO, κανένας κρύος first paint που να μετράει) και το SPA κρατά ένα
μόνο mental model: Pinia stores + polling.

**Χωρίς login.** Το project τρέχει τοπικά· η D17 είχε ήδη σημειώσει ότι το
authentication για UI είναι ξεχωριστή μελλοντική απόφαση — δεν την παίρνουμε
τώρα.

**Το `ADMIN_BEARER_TOKEN` δεν φτάνει ποτέ στον browser.** Ο browser μιλά
μόνο στο `/api/**` του Nuxt· ένας catch-all Nitro server route κάνει proxy
προς το backend και εγχέει το `Authorization` header από το runtimeConfig
(`NUXT_ADMIN_BEARER_TOKEN`). Ο `BearerGuard` του API μένει ως έχει — το
backend δεν χαλαρώνει επειδή απέκτησε UI.

**Το τίμημα:** αν το `apps/web` εκτεθεί εκτός localhost, όλα είναι ανοιχτά
σε όποιον βλέπει τη θύρα. Ρητός περιορισμός: dev server και τεκμηρίωση
δένουν σε localhost· έκθεση στο δίκτυο απαιτεί πρώτα απόφαση authentication.

## D23 — Το UI διαβάζει μόνο το read-model της Mongo — ποτέ ζωντανό Zoho

> **Εξέλιξη με το [D33](#d33--το-needs_review-αποκτά-ενέργειες-χειριστή-το-read-only-του-d23-παίρνει-τη-ρητή-εξαίρεσή-του).**
> Η «v1 read-only» παρακάτω απέκτησε τη ρητή εξαίρεση που η ίδια προέβλεπε:
> τρεις ενέργειες χειριστή πάνω σε `NEEDS_REVIEW` (approve, dismiss, rerun).
> Κάθε άλλο status και το read-model καθαυτό μένουν όπως εδώ.

Η εξερεύνηση triage και το dashboard πατούν σε **νέα read-only admin
endpoints** (`GET /admin/messages`, `GET /admin/messages/:id`,
`GET /admin/stats`) πάνω στα `processed_messages` και `classification_audit`.
Server-side pagination και φίλτρα — ποτέ «φέρε τα όλα» στον browser.

Καμία κλήση προς Zoho Mail/Desk ανά προβολή σελίδας: τα rate limits του Zoho
ανήκουν στο pipeline, όχι σε ένα refresh του browser. Το UI δείχνει ό,τι
κρατά η Mongo (subject, fromAddress, decision, audit) — **όχι** το σώμα του
email, που έτσι κι αλλιώς δεν αποθηκεύεται. Μοναδική εξαίρεση ζωντανών
κλήσεων: τα υπάρχοντα discovery endpoints (T31), on-demand μέσα από τη
φόρμα ρυθμίσεων — εκεί ο άνθρωπος ζητά ρητά φρέσκια λίστα.

**Η v1 είναι read-only.** Καμία ενέργεια πάνω σε μήνυμα (replay, approve,
re-classify) — κάθε τέτοια πράξη θέλει δικές της αποφάσεις (idempotency,
συνέπεια με φακέλους D16) και δική της φάση.

**Το τίμημα:** ο χειριστής που θέλει να δει το πλήρες email ανοίγει το Zoho
Mail — το UI του δίνει το `zohoMessageId` και τον φάκελο, όχι το περιεχόμενο.

## D24 — Η έκβαση σημαίνεται· η μετακίνηση γίνεται επιλογή ανά απόφαση

Το D16 όρισε ότι **κάθε** μήνυμα φεύγει από το inbox σε φάκελο. Αυτό μένει
προεπιλογή, αλλά παύει να είναι ο μόνος τρόπος: η έκβαση μπορεί πλέον να
δηλωθεί με **ετικέτα** (label) του Zoho Mail, με το μήνυμα να μένει εκεί που
είναι.

Ο λόγος είναι ότι το D16 έλυνε ένα πρόβλημα ορατότητας με ένα εργαλείο που
έχει παρενέργεια: για να δει κανείς τι έκανε το σύστημα, το μήνυμα έπρεπε να
φύγει από το σημείο που το ψάχνει ο άνθρωπος. Η ετικέτα δίνει την ίδια
πληροφορία χωρίς να μετακινήσει τίποτα — και σε λογαριασμό όπου το inbox
είναι κοινός χώρος δουλειάς, η μετακίνηση κοστίζει περισσότερο από όσο
αποδίδει.

Η επιλογή είναι **ανά απόφαση**, όχι καθολική, με τρεις τιμές:

| Τιμή | Τι κάνει |
|---|---|
| `move` | Μετακίνηση σε φάκελο — η συμπεριφορά του D16, προεπιλογή |
| `label` | Ετικέτα, το μήνυμα μένει στη θέση του |
| `both` | Και τα δύο |

Ανά απόφαση και όχι καθολικά, γιατί οι τρεις εκβάσεις δεν έχουν την ίδια
σχέση με το inbox: όσα έγιναν ticket έχουν ήδη αντίγραφο αλλού και το να
φύγουν καθαρίζει, ενώ όσα περιμένουν ανθρώπινο έλεγχο έχουν λόγο να μείνουν
μπροστά στα μάτια του ανθρώπου. Το τίμημα είναι τριπλάσια επιφάνεια
ρυθμίσεων και validation.

**Σε `label` δεν μπαίνει σήμανση ως διαβασμένο.** Το `markAsRead` υπήρχε ώστε
ένα μήνυμα που έφυγε από το inbox να μην εμφανίζεται αδιάβαστο στον επόμενο
φάκελο· ένα μήνυμα που **μένει** στο inbox και σημαίνεται διαβασμένο χάνει
ακριβώς την ορατότητα για την οποία δεν μετακινήθηκε. Παραμένει στο `move`
και στο `both`, όπου το μήνυμα όντως αλλάζει θέση.

**Οι φάκελοι-προορισμοί παύουν να είναι υποχρεωτικές ρυθμίσεις.** Δεν
εκφράζεται «υποχρεωτικό αν» στο `required` του `SETTINGS_DEFINITION` — είναι
type-level εγγύηση (`RequiredSettingKey` → `ConfiguredSettingsSnapshot`), όχι
απλή σημαία. Ο έλεγχος μετακομίζει από τον compiler στο readiness gate και
στο validation του PUT, ως **σημασιολογικός**: κάθε απόφαση πρέπει να έχει
ρυθμισμένο ό,τι ζητά το δικό της disposition — φάκελο, ετικέτα ή και τα δύο.
Καμία εγγύηση δεν χαλαρώνει: το act stage ήδη ανέχεται απόντα id και
επιστρέφει `FOLDER_NOT_CONFIGURED` αντί να στείλει κενό `destfolderId`, και ο
poller εξακολουθεί να σταματά όσο το gate είναι κλειστό (D18).

**Επιβεβαιωμένα σχήματα του API** (ζωντανές κλήσεις, 2026-07-29 — δες D15 για
το γιατί δεν εμπιστευόμαστε την τεκμηρίωση):

- `PUT /updatemessage` δέχεται `mode: "applyLabel"` και `"removeLabel"`.
- Το `labelId` είναι **array of strings**: `["<id>"]`. Σκέτο string ή αριθμός
  απαντά `JSON_PARSE_ERROR`, που δεν λέει τίποτα για τον τύπο.
- Το υπάρχον scope `ZohoMail.messages.UPDATE` **αρκεί** για apply/remove.
- Η **ανάγνωση** της λίστας ετικετών (`GET /accounts/{id}/labels`) απαιτεί
  scope που το σημερινό refresh token **δεν έχει** (`INVALID_OAUTHSCOPE`).
  Μέχρι να ανανεωθεί, το discovery endpoint απαντά `502` με ρητή αιτία — ίδιο
  μοτίβο με κάθε άλλη αποτυχία discovery, ποτέ κενή λίστα (D19).
- Το `updatemessage` **δεν επικυρώνει το messageId**: `markAsRead` σε
  ανύπαρκτο id απαντά `200 success`. Ένα `200` δεν αποδεικνύει ότι έγινε κάτι,
  οπότε η αποδοχή θέλει ελεγχόμενο ζωντανό πείραμα, όχι mock.

**Το τίμημα:** σε `label` το inbox δεν αδειάζει ποτέ — ο poller ξαναβλέπει τα
ίδια μηνύματα σε κάθε κύκλο και τα απορρίπτει στο claim. Λειτουργικά ασφαλές
(το claim είναι idempotent, το watermark προχωρά με `receivedTime`), αλλά
σημαίνει ότι το «πόσο γεμάτο είναι το inbox» παύει να είναι δείκτης υγείας.

> **Ενημέρωση 2026-07-30 — το scope επαληθεύτηκε ζωντανά.** Ο χρήστης
> πρόσθεσε `ZohoMail.tags.READ` στο Mail refresh token και το
> `GET /api/accounts/{id}/labels` δούλεψε (λογαριασμός `thomas@pointer.gr`,
> 14 ετικέτες). Το σχήμα της τεκμηρίωσης ήταν λάθος στο όνομα: το πεδίο
> είναι **`displayName`**, όχι `labelName` (που δεν υπάρχει καν στην
> απάντηση). Το `tagId` έχει ίδια τιμή με το `labelId`. Τα υπόλοιπα πεδία
> μιας εγγραφής: `sequence`, `color`, `URI`. Διορθώθηκαν `ZohoMailLabelWire`,
> `toMailLabel` (`zoho-mail.client.ts`) και `toLabelList`
> (`scripts/zoho-discover.mjs`) — έγραφαν όλα `labelName`.

## D25 — Το redaction γίνεται τέσσερις στρώσεις, fail-closed, χωρίς vault

Το `apps/api/src/common/text/redactor.ts` του T04 έσβηνε τέσσερα πράγματα με
regex (`password`, IBAN, κάρτα, ΑΦΜ) και επέστρεφε **πάντα** κείμενο. Ένα
επικολλημένο `wp-config.php`, ένα private key ή ένα `AKIA…` περνούσαν αυτούσια
προς το LLM και γράφονταν στο `classification_audit.redactedInput`. Η Φάση 12
(T57–T60) το ξανάγραψε ως **στρώσεις με σαφή σειρά** και **fail-closed
έκβαση**.

### Οι τέσσερις στρώσεις και η δεσμευτική σειρά τους

Η σειρά **δεν** είναι στιλιστική. Είναι η σειρά που εγγυάται ότι το ισχυρότερο
σήμα κερδίζει την επικάλυψη, και κωδικοποιείται στο `PRIORITY` του
`resolveOverlaps()`:

1. **Στρώση 1 — μυστικά χωρίς λέξη-κλειδί** (`secret-scanner.ts`, T58):
   private key blocks, provider tokens (`sk-`, `AKIA`, `ghp_`, `AIza`, …), JWT,
   connection strings με credentials, basic-auth URLs, τιμές του
   `wp-config.php`, `password=` σε ini (`.my.cnf`), WHM/cPanel/Plesk tokens.
2. **Στρώση 1α — κωδικοί με λέξη-κλειδί δίπλα** (T04, διορθωμένη στο T61):
   `password`/`pwd`/`κωδικός`/`συνθηματικό` + τιμή. Τρεις **διατεταγμένοι**
   κλάδοι: με διαχωριστικό `:`/`=` σβήνεται ό,τι ακολουθεί ως το τέλος γραμμής
   (με ως δύο λέξεις ανάμεσα, «ο κωδικός **του panel**: …»)· με **κλειστή λίστα
   συνδετικών** (`μου είναι`, `είναι`, `μου`, `is`) σβήνεται **μία** λέξη που
   περνά τη `looksLikeSecret()`· χωρίς τίποτα από τα δύο, ό,τι ακολουθεί ως το
   τέλος γραμμής, που περνά μόνο αν είναι μία μόνο λέξη.
3. **Στρώση 1β — εντροπία** (`entropy.ts`, T57, διορθωμένη στο T61): tokens ≥20
   χαρακτήρων με Shannon > 3.5 bits/char και ≥3 από τις 4 κατηγορίες
   χαρακτήρων, με allowlist γνωστών σχημάτων (UUID, git SHA, message-id,
   boundary, DKIM, domain/URL, **δομημένος κώδικας ή μονοπάτι**, και κάθε token
   με ελληνικό γράμμα). Το allowlist ρωτιέται και για το ακέραιο token και για
   το token **χωρίς την περιβάλλουσα στίξη**, και το span που σβήνεται δεν
   περιλαμβάνει τη στίξη.
4. **Στρώση 2 — αναγνωριστικά με checksum** (`greek-ids.ts`, `luhn.ts`, T57):
   IBAN (mod-97), κάρτα (Luhn), ΑΦΜ (βάρη 2^8…2^1), ΑΜΚΑ (ΗΗΜΜ + Luhn),
   ταυτότητα (σχήμα + ομόγραφα + λέξη-κλειδί), κινητό, CVV με ετικέτα.

Η στρώση 2 **σφίγγει**, δεν χαλαρώνει: πριν σβηνόταν οτιδήποτε έμοιαζε με IBAN
ή ΑΦΜ, τώρα απαιτείται checksum. Το μονοπάτι «ετικέτα ΑΦΜ δίπλα» μένει χωρίς
checksum επίτηδες — ένα ΑΦΜ που ο πελάτης έγραψε λάθος είναι εξίσου προσωπικό
δεδομένο.

Η ταξινόμηση κερδίζει από τα **placeholders ανά τύπο και τιμή**: δύο εμφανίσεις
του ίδιου IBAN γίνονται και οι δύο `[IBAN_1]`, δύο διαφορετικά `[IBAN_1]` και
`[IBAN_2]`. Το μοντέλο βλέπει τι είδους δεδομένο έλειψε και ποιες σβησμένες
τιμές είναι η ίδια — πληροφορία που το σκέτο `[REDACTED]` έσβηνε. Τα τέσσερα
«μυστικά» μοιράζονται επίτηδες το `SECRET`: η διάκριση «entropy» έναντι
«password» δεν προσθέτει σήμα ταξινόμησης.

### Fail-closed: `blocked` σημαίνει «δεν στέλνουμε τίποτα»

Το `RedactionResult` είναι discriminated union· σε `blocked` το `text` είναι
σταθερά `null` και ο compiler δεν επιτρέπει να διαβαστεί κείμενο. Το δέντρο
απόφασης, με **αυτή** τη σειρά:

1. `SCAN_ERROR` — οποιαδήποτε εξαίρεση μέσα στο scanning. Προηγείται όλων, στο
   `try/catch` του `redact()`. Το σφάλμα **δεν λογγάρεται και δεν προωθείται**:
   το μήνυμά του μπορεί να κουβαλά το ίδιο το κείμενο.
2. `PRIVATE_KEY` — υπάρχει έστω ένα `key-block` span.
3. `MULTIPLE_SECRETS` — ≥3 **διακριτές** τιμές τύπου password/secret. Τρεις
   εμφανίσεις του ίδιου κωδικού είναι ένα μυστικό, όχι τρία. Το **`entropy`
   δεν μετράει** εδώ (T61): μια απόφαση αποκλεισμού δεν στηρίζεται στο πιο
   αδύναμο heuristic που έχουμε — η εντροπία είναι εικασία πάνω σε κατανομή
   χαρακτήρων, ενώ το `sk-ant-…` και το `define('DB_PASSWORD',…)` είναι
   βεβαιότητες. Τα entropy hits συνεχίζουν να **λογοκρίνονται** κανονικά.
4. `STRUCTURED_DUMP` — SQL dump, CSV export (≥5 στήλες σε ≥10 γραμμές), ή
   συνεχόμενο base64 blob >2KB.
5. `MOSTLY_SENSITIVE` — λογοκριμένο ποσοστό >30%, **και** ≥150 λογοκριμένοι
   χαρακτήρες (δες την πρώτη απόκλιση παρακάτω).

`blocked` σημαίνει `NEEDS_REVIEW` με λόγο `CONTENT_BLOCKED_SENSITIVE` και
**καμία κλήση** στο LLM — ούτε για το θέμα. Το `NormalizeStage` θέτει
`ctx.redactionBlock` και τα `redactedText`/`redactedSubject` μένουν
`undefined`· ο classifier ελέγχει το `redactionBlock` **πρώτο**. Αν μπλοκάρει
είτε το σώμα είτε το θέμα, μπλοκάρει το μήνυμα: δεν στέλνουμε το μισό.

Το `ctx.bodyText` συνεχίζει να πάει **πλήρες και αυτούσιο** στο Desk, ακόμη και
σε `blocked`. Ο agent υποστήριξης πρέπει να δει τα πάντα, μαζί με τον κωδικό
που έστειλε ο πελάτης. Μόνο το LLM βλέπει το λογοκριμένο.

### Γιατί δεν υπάρχει vault και δεν υπάρχει `rehydrate`

Ο χάρτης «τύπος + τιμή → placeholder» ζει σε τοπική `Map` μέσα στο
`applySpans()` και **πεθαίνει με το `return`**: δεν επιστρέφεται, δεν
αποθηκεύεται, δεν λογγάρεται, δεν μπαίνει σε κανένα πεδίο του
`RedactionResult`. Τρεις λόγοι:

- Το LLM παράγει **structured schema** (category, priority, department,
  confidence), όχι κείμενο ticket. Δεν υπάρχει έξοδος του μοντέλου μέσα στην
  οποία θα χρειαζόταν να ξαναμπεί ένα IBAN.
- Το πλήρες κείμενο πάει **ήδη** στο Desk μέσω `ctx.bodyText`. Το `rehydrate`
  δεν θα πρόσθετε πληροφορία που λείπει από κάπου.
- Ένα `rehydrate` **μετά** τον `sanitizer.ts` θα ξανάβαζε μυστικά σε πεδίο που
  γράφεται σε εξωτερικό API, με βάση output που ο `sanitizer.ts` θεωρεί ρητά
  untrusted και υπαγορεύσιμο από εχθρικό email. Η ασφάλεια θα κρεμόταν από την
  υπόθεση ότι το μοντέλο δεν επινόησε placeholder.

### Γιατί οι σταθερές δεν είναι ρυθμίσεις (αντίθετα με το D17)

Το D17 έβγαλε τις **λειτουργικές** ρυθμίσεις στη Mongo, ώστε να αλλάζουν από το
UI χωρίς restart. Τα κατώφλια αυτού του module μένουν **σταθερές στον κώδικα**:
`BLOCK_DISTINCT_SECRETS`, `BLOCK_SENSITIVE_RATIO`, `MIN_SENSITIVE_CHARS`,
`BASE64_BLOB_MAX_CHARS`, `CSV_MIN_*`, `ENTROPY_THRESHOLD`, `MIN_SECRET_LENGTH`.

Ο λόγος είναι ότι ένα `blockRedactionRatio: 0.99` από τη φόρμα ρυθμίσεων
ακυρώνει ολόκληρο το module — και το ακυρώνει **σιωπηλά**, με πράσινα tests και
χωρίς κανένα σφάλμα. Ένα όριο ασφαλείας που μπορεί να χαλαρώσει από UI δεν
είναι όριο ασφαλείας. Αλλαγή τους απαιτεί commit, review και πράσινα tests.

Το `maxContentChars` **παραμένει** ρύθμιση: είναι λειτουργική επιλογή (πόσο
κείμενο αξίζει να πληρώσουμε σε tokens), όχι όριο ασφαλείας. Η χειρότερη
συνέπεια μιας κακής τιμής είναι κόστος ή χαμένο context, ποτέ διαρροή.

### Threat model

Ο αντίπαλος δεν είναι εισβολέας· είναι **ο πελάτης που βοηθάει**. Στέλνει
credentials επειδή νομίζει ότι πρέπει: cPanel κωδικό, ολόκληρο
`wp-config.php`, `.my.cnf`, private key για να «εγκαταστήσετε το SSL», dump της
βάσης. Δεύτερη πηγή: **ο συνάδελφος** που κάνει forward ένα thread όπου ένας
κωδικός γράφτηκε πριν πέντε μηνύματα.

Τα assets που προστατεύονται: (α) το prompt προς τον **τρίτο πάροχο**
(OpenRouter → upstream μοντέλο) και (β) τα `classification_audit.redactedInput`
**και `classification_audit.sentPrompt`**, που είναι **μόνιμα** στη Mongo. Το
κανάλι διαρροής είναι το ίδιο για τα δύο, γιατί ό,τι στέλνεται καταγράφεται.

> **Ενημέρωση στο T72 (D30).** Η τελευταία πρόταση ήταν σχεδόν κυριολεξία και
> έγινε κυριολεξία: μέχρι τότε το asset (β) ήταν το λογοκριμένο **σώμα** και
> μόνο, ενώ το asset (α) περιλάμβανε και τον αποστολέα και το λογοκριμένο
> θέμα. Το `sentPrompt` κρατά πλέον ολόκληρο το user message όπως στάλθηκε,
> οπότε τα (α) και (β) έχουν το **ίδιο** περιεχόμενο. Δες D30.

Ρητά **εκτός** μοντέλου: κακόβουλος χειριστής με πρόσβαση στη Mongo, διαρροή
του `.env`, ο agent του Desk που διαβάζει το ticket (βλέπει επίτηδες τα πάντα),
και τα ίδια τα συνημμένα (δες κενό 5). Η ζημιά που υπολογίζουμε δεν είναι
«κάποιος έκλεψε κωδικό»· είναι «ένας κωδικός πελάτη έφυγε σε τρίτο πάροχο και
κάθεται για πάντα σε append-only collection».

### Τα γνωστά κενά — παραδοτέο, όχι ομολογία αποτυχίας

Αυτή η λίστα ανήκει στον φάκελο συμμόρφωσης. Είναι ρητή δήλωση του τι **δεν**
πιάνει το module, ώστε να μη θεωρηθεί ποτέ ότι πιάνει:

1. Το `classification_audit.redactedInput` είναι **μόνιμο** στη Mongo,
   append-only, χωρίς TTL. Ό,τι ξεφύγει από τις στρώσεις κάθεται εκεί για
   πάντα.
   **Διευρύνθηκε στο T72 (D30):** δίπλα του γράφεται πλέον και το
   `sentPrompt`, το user message αυτούσιο — αποστολέας, λογοκριμένο θέμα,
   λογοκριμένο σώμα, οριοθέτες με nonce. Άρα το σώμα κάθεται **δύο φορές**
   στο ίδιο document, με τους ίδιους ακριβώς όρους: append-only, χωρίς TTL,
   χωρίς μηχανισμό διαγραφής. Το κενό δεν αλλάζει είδος, μεγαλώνει σε
   επιφάνεια.
2. Ονόματα, emails, domains, IPs πελατών **δεν** αφαιρούνται — ρητή απόφαση,
   νομική βάση, χρήσιμα για ταξινόμηση.
3. Κωδικός σε τρέχοντα λόγο **χωρίς καμία λέξη-κλειδί** και κάτω από το κατώφλι
   εντροπίας («το βάζω hunter2 και δεν μπαίνει») **περνά**. Καμία στρώση χωρίς
   NER δεν τον πιάνει. **Μερικώς διορθώθηκε στο T61**: όταν υπάρχει λέξη-κλειδί
   και μία από τις συνδετικές ακολουθίες («ο κωδικός **μου είναι** hunter2»), η
   τιμή σβήνεται πλέον από τη στρώση 1α. Χωρίς λέξη-κλειδί —«το βάζω hunter2»—
   το κενό μένει ακέραιο: μόνο NER θα το έπιανε.
4. Τα `hits.index` **δεν** επιβιώνουν διπλού redaction — αναφέρονται στο
   κείμενο εισόδου.
5. Τα **συνημμένα δεν σαρώνονται**: τα bytes πάνε στο Desk μέσω
   `attachment-policy.ts` χωρίς redaction. Ένα `.sql` με κωδικούς φτάνει
   ακέραιο στο ticket.
6. Η **ταυτότητα** είναι το μόνο αναγνωριστικό χωρίς checksum — σβήνεται μόνο
   με context keyword, άρα μια σκέτη `ΑΒ 123456` περνά.
7. Ο **entropy scanner είναι συντηρητικός** (≥20 χαρακτήρες): ένα τυχαίο
   password 16 χαρακτήρων χωρίς ετικέτα περνά. Ρητή επιλογή υπέρ των λιγότερων
   false positives. Το ίδιο κατώφλι έκανε μη-προβλέψιμη τη λογοκρισία emails
   πελατών ανάλογα με το μήκος τους· δες κενό 17.
8. **NER/ML στρώση**: ρητά μελλοντική, δεν υπάρχει.
9. **Το entropy allowlist εξαιρεί κάθε token που περιέχει ελληνικό γράμμα.**
   Άρα ένα τυχαίο μυστικό με **έναν** ελληνικό χαρακτήρα μέσα δεν πιάνεται
   ποτέ από τη στρώση 1β. Είναι συνειδητό trade-off (μια σύνθετη ελληνική λέξη
   έχει ψηλή εντροπία χωρίς να είναι μυστικό), αλλά είναι **πραγματικό
   bypass** και πρέπει να γραφτεί ως τέτοιο.
10. **Το `isValidIban` δεν έχει πίνακα μηκών ανά χώρα** — μόνο το `GR`
    ελέγχεται για 27 χαρακτήρες. Ένα ανούσιο 34-χαρακτηρο string με άγνωστο
    κωδικό χώρας που τυχαία περνά το mod-97 (πιθανότητα ~1/97) σβήνεται. Είναι
    διεύρυνση της λογοκρισίας, **όχι** διαρροή.
11. **Το `key-block` span καταπίνει την ουρά του μηνύματος** όταν λείπει το
    `-----END-----`: το lazy pattern επεκτείνεται μέχρι το τέλος κειμένου.
    Αβλαβές λειτουργικά (κάθε key block δίνει `blocked/PRIVATE_KEY` και
    `text: null`), αλλά το μήκος στο `hits` είναι παραπλανητικό για μετρικές.

**Τα επόμενα τρία βρέθηκαν από τα fixtures του T60** — δηλαδή μόνο όταν το
κείμενο πέρασε ολόκληρη την αλυσίδα `normalize → redact`, όχι από κανένα unit
test. Είναι όλα **false positives**: λογοκρίνουν ή μπλοκάρουν αθώο κείμενο. Το
T60 τα κατέγραψε χωρίς να τα διορθώσει (δεν του ανήκουν τα αρχεία)· **και τα
τρία διορθώθηκαν στο T61**. Το ιστορικό τους μένει εδώ αυτούσιο, γιατί εξηγεί
γιατί το φράγμα είναι όπως είναι.

12. **Ένα σκέτο PHP stack trace μπλοκάρει το μήνυμα.** Τα tokens των frames
    (`/home/…/class-wc-order.php(1200):`, `WC_Order->get_items('line_item')`)
    έχουν ≥20 χαρακτήρες, 3 κατηγορίες και εντροπία ~4.5, οπότε περνούν τη
    στρώση 1β· τρία διαφορετικά αρκούν για `MULTIPLE_SECRETS`. Δηλαδή ένα
    απολύτως αθώο email σφάλματος δεν φτάνει ποτέ στο LLM και καταλήγει σε
    ανθρώπινο review. Ο `collapseLogBlocks` περιορίζει το πλήθος (5 γραμμές
    ανά block) αλλά δεν το αποτρέπει.
    **Διορθώθηκε στο T61, με δύο ανεξάρτητα σκέλη:** (α) το `entropy` δεν
    μετράει πια στο `MULTIPLE_SECRETS` και (β) το allowlist της στρώσης 1β
    αναγνωρίζει τον δομημένο κώδικα και τα μονοπάτια — token με `/`, με γνωστή
    κατάληξη αρχείου (`.php`, `.js`, `.sql`, `.log`, …), με `->` ή `::`, ή με
    παρένθεση κολλημένη σε αναγνωριστικό (`get_items('line_item')`). **Νέα
    κατάσταση:** το fixture 04 δίνει `safe` με **μηδέν** hits — το email φτάνει
    ακέραιο στο LLM. Τα κατώφλια (3.5, 20 χαρακτήρες) **δεν** άλλαξαν: το
    πρόβλημα δεν ήταν η ευαισθησία, ήταν τι μετράει ως λόγος αποκλεισμού και τι
    θεωρείται τυχαίο.
13. **Το `κωδικ[οα]\p{L}{0,2}` δεν ξεχωρίζει το `κωδικός` από το `κώδικα`.**
    Οτιδήποτε ακολουθεί τη λέξη «κώδικα» σβήνεται ως κωδικός — ακόμη και ο
    **δικός μας** marker `[… 33 γραμμές log/κώδικα παραλείφθηκαν]`, όπου
    σβήνεται η λέξη «παραλείφθηκαν]». Το ίδιο ισχύει για κάθε «στείλτε μου τον
    κώδικα παρακολούθησης».
    **Διορθώθηκε στο T61.** Το `fold()` αφαιρεί τον τόνο, άρα η διάκριση γίνεται
    στην **κατάληξη**: η λέξη-κλειδί είναι πλέον `κωδικο\p{L}{0,2}`. Το
    `κωδικός` κλίνεται αποκλειστικά σε `-ός/-ού/-ό/-οί/-ούς`, καμία πτώση του
    δεν αρχίζει από `κωδικα-`, ενώ το `κώδικας` δίνει `κώδικα(ς)`/`κώδικες`.
    Άρα ο διαχωρισμός είναι **καθαρός**: δεν χάνεται καμία μορφή κωδικού που
    πιανόταν πριν. Το `συνθηματικ[οα]` έμεινε ως ήταν — το `συνθηματικά` είναι
    πληθυντικός του ίδιου ουσιαστικού, όχι άλλη λέξη.
14. **Το entropy allowlist είναι αγκυρωμένο στο ολόκληρο token, οπότε
    γειτονική στίξη το ακυρώνει.** Ένα git SHA γραμμένο `(3f8a…f0a1)` ή
    `3f8a…f0a1).` σβήνεται ως `[SECRET_1]`, ενώ το ίδιο SHA με κενά γύρω του
    περνά καθαρό. Με την ίδια λογική, η στρώση 1β σβήνει και ετικέτες που η
    στρώση 1 κρατά **επίτηδες** ορατές: τα tokens `define('SECURE_AUTH_KEY',`
    και `define('LOGGED_IN_KEY',` γίνονται `[SECRET_n]`.
    **Διορθώθηκε στο T61 για τη στίξη**: το allowlist ρωτιέται και για το
    ακέραιο token και για το token χωρίς την περιβάλλουσα στίξη
    (`()[]{}<>,.;:!?"'`), και το span που σβήνεται καλύπτει **μόνο** το token.
    Αν το κόψιμο της στίξης ρίχνει το token κάτω από τα κατώφλια, κρίνεται το
    ακέραιο token: το `!` είναι νόμιμος χαρακτήρας κωδικού και το κόψιμο δεν
    επιτρέπεται να **χάνει** μυστικά, μόνο να μη σβήνει αθώα.
    **Μένει ανοιχτό** το δεύτερο μισό: τα `define('SECURE_AUTH_KEY',` και
    `define('LOGGED_IN_KEY',` εξακολουθούν να σβήνονται από τη στρώση 1β
    (fixture 02), γιατί μετά το κόψιμο της στίξης παραμένουν ≥20 χαρακτήρες με
    3 κατηγορίες και εντροπία ~4. Απώλεια **σήματος**, όχι διαρροή.
15. **Το allowlist «δομημένος κώδικας ή μονοπάτι» είναι το τίμημα της
    διόρθωσης 12.** Το `/` ανήκει και στο αλφάβητο του base64, οπότε ένα
    base64/hex μυστικό που περιέχει `/` δεν πιάνεται πια από τη στρώση 1β. Ίδια
    λογική για ένα μυστικό που τυχαία περιέχει `->`, `::` ή γνωστή κατάληξη
    αρχείου. Είναι συνειδητή επιλογή: η εναλλακτική —να μπλοκάρει κάθε email με
    stack trace— κοστίζει καθημερινά, ενώ αυτό το bypass αφορά μια στενή
    κατηγορία που η στρώση 1 (προθέματα providers, JWT, connection strings) και
    η 1α (λέξη-κλειδί δίπλα) πιάνουν **χωρίς** να ρωτήσουν την εντροπία.
16. **Ο κλάδος του συνδετικού που άνοιξε το T61 έκρινε την τιμή με την ίδια
    `looksLikeSecret()` που έχουν και οι άλλοι δύο κλάδοι — και το σκέλος
    «≥10 χαρακτήρες» εκεί ήταν λάθος κριτήριο σε αυτόν συγκεκριμένα.** Μια
    απλή ελληνική λέξη σε τρέχοντα λόγο («λανθασμένος», «ξεχασμένος»,
    «κλειδωμένος») έχει συχνά ≥10 χαρακτήρες χωρίς να είναι κωδικός, και
    σβηνόταν σαν να ήταν: `'ο κωδικός είναι λανθασμένος, τι κάνω;'` γινόταν
    `'ο κωδικός είναι [SECRET_1] τι κάνω;'`.
    **Διορθώθηκε στο T62.** Ξεχωριστό, αυστηρότερο predicate
    (`looksLikeSecretAfterConnective`) μόνο για τον κλάδο του συνδετικού: η
    τιμή γίνεται δεκτή μόνο αν περιέχει ψηφίο ή σύμβολο — ποτέ μόνο επειδή
    είναι μεγάλη. Η στίξη τέλους πρότασης κολλητή στο τέλος της τιμής (π.χ. το
    κόμμα σε «λανθασμένος,») δεν μετράει ως «σύμβολο» για αυτή την κρίση,
    αλλιώς θα περνούσε από την πίσω πόρτα. Οι άλλοι δύο κλάδοι και η
    `looksLikeSecret()` **δεν** άλλαξαν.
    **Νέο, στενότερο κενό που μένει ρητά αποδεκτό:** ένας **καθαρά αλφαβητικός**
    κωδικός μετά από συνδετικό δεν πιάνεται πια (`'ο κωδικός μου είναι
    papadopoulos'`). Το δεχόμαστε επειδή με διαχωριστικό (`ο κωδικός μου είναι:
    papadopoulos`) ή χωρίς συνδετικό (`ο κωδικός papadopoulos`) η ίδια τιμή
    **συνεχίζει** να πιάνεται κανονικά — χάνεται μόνο η τομή «συνδετικό +
    αμιγώς αλφαβητικός κωδικός», στενότερη περίπτωση από το over-redaction που
    διορθώνει, και τα panel του domain (cPanel, Plesk, WordPress) επιβάλλουν
    σχεδόν πάντα ψηφίο ή σύμβολο σε πραγματικό κωδικό.
    **Δεύτερο κενό της ίδιας διόρθωσης, βρέθηκε με ζωντανή δοκιμή μετά το T62:**
    όταν το μοναδικό σύμβολο ενός αλφαβητικού κωδικού είναι **στίξη τέλους
    πρότασης στο τέλος της τιμής**, το trim το αφαιρεί και ο κωδικός δεν
    πιάνεται: `'ο κωδικός μου είναι MyPassword!'` μένει αναλλοίωτο, ενώ
    `'ο κωδικός μου είναι Sunshine#'` σβήνεται κανονικά (το `#` δεν είναι στη
    λίστα στίξης). Τότε κρίθηκε **αναπόφευκτη ισορροπία**: το `!` είναι
    ταυτόχρονα σημείο στίξης και σύνηθες σύμβολο κωδικού, και αν βγει από τη
    λίστα, το `'ο κωδικός είναι λάθος!'` ξαναρχίζει να σβήνεται — δηλαδή
    επιστρέφει ακριβώς το over-redaction που το T62 ήρθε να λύσει.
    **Διορθώθηκε στο T80.** Η ισορροπία ήταν αναπόφευκτη μόνο ανάμεσα στους δύο
    δρόμους που είχαν εξεταστεί (το `!` μέσα ή έξω από τη λίστα στίξης).
    Υπάρχει τρίτος: το trim **μένει** ακέραιο, αλλά παύει να είναι τελεσίδικο
    όταν η ίδια η τιμή δείχνει κωδικός για **ανεξάρτητο** λόγο. Ο ανεξάρτητος
    λόγος είναι το **mixed case**. Η `looksLikeSecretAfterConnective` δέχεται
    πλέον την τιμή όταν, μετά το trim, δεν βρίσκεται σύμβολο αλλά (α) υπήρχε
    σύμβολο **πριν** το trim **και** (β) η τιμή έχει mixed case — κεφαλαίο
    γράμμα σε θέση **μετά** τον πρώτο χαρακτήρα **και** πεζό γράμμα κάπου μέσα
    (`hasMixedCase`, με `\p{Lu}`/`\p{Ll}` ώστε να ισχύει και στα δύο αλφάβητα).
    Χρειάζονται και τα δύο σκέλη: μόνο το πρώτο θα δεχόταν το «ΛΑΘΟΣ!», μόνο το
    δεύτερο το «λάθος!», και το αρχικό κεφαλαίο του «Λάθος!» δεν μετράει.
    Το `MyPassword!` και το `SecretPass.` σβήνονται πλέον, ενώ τα «λάθος!»,
    «Λάθος!», «ΛΑΘΟΣ!» και «λανθασμένος,» μένουν ανέγγιχτα. Ένα σημείο άξιο
    προσοχής στην υλοποίηση: το mixed case κρίνεται στο **αρχικό** κείμενο, όχι
    στο folded που δίνει τα matches — το `fold()` πεζοποιεί, οπότε εκεί το σήμα
    έχει ήδη χαθεί· γι' αυτό η `findPasswords` παίρνει πλέον και τα δύο κείμενα,
    όπως ήδη έκαναν οι `findIbans`/`findAfms`/`findIdCards`.
    **Νέο, ακόμη στενότερο κενό που μένει ρητά αποδεκτό:** λέξη τρέχοντος λόγου
    με **εσωτερικό κεφαλαίο** και στίξη τέλους (π.χ. `ΚαλόΠρωί!`, `WordPress!`)
    θα λογοκριθεί άδικα, αν βρεθεί ακριβώς μετά από λέξη-κλειδί και συνδετικό.
    Είναι πολύ στενότερο από τη διαρροή που κλείνει και πέφτει στη **σωστή**
    πλευρά του D25: over-redaction, όχι διαρροή.
17. **Το allowlist «διεύθυνση email» (T97) είναι το τίμημα της διόρθωσης ενός
    πραγματικού false positive.** Βρέθηκε με ζωντανό μήνυμα (2026-08-02,
    WordPress compromise report): ο πελάτης έδινε δύο διευθύνσεις επικοινωνίας
    στην ίδια γραμμή, και η μία σβηνόταν ως `[SECRET_1]` **μόνο** επειδή είχε
    ακριβώς 20 χαρακτήρες (`Reanmarkop@gmail.com`), ενώ η άλλη με 19
    (`Johnkabou@gmail.com`) περνούσε από τύχη. Αυτό συγκρούεται ευθέως με το
    κενό 2: emails πελατών δεν αφαιρούνται, ρητή απόφαση. Το τίμημα: ένα
    μυστικό κρυμμένο σε μορφή διεύθυνσης email — `AKIAIOSFODNN7@example.com`
    — δεν πιάνεται πια από τη στρώση 1β. Είναι στενότερο από τη ζημιά που
    κλείνει (κάθε διεύθυνση email ≥20 χαρακτήρων σβηνόταν αδιακρίτως), τα
    πραγματικά provider tokens τα πιάνει η στρώση 1 με πρόθεμα και όχι με
    εντροπία, και η επιλογή πέφτει στη σωστή πλευρά **αυτής** της στρώσης, που
    είναι ρητά συντηρητική.

### Δύο αποκλίσεις από το αρχικό σχέδιο, ως αποφάσεις

**`MIN_SENSITIVE_CHARS = 150`** — σταθερά που **δεν** υπήρχε στο αρχικό σχέδιο.
Ο σκέτος κανόνας `redacted/total > 30%` μπλοκάρει σύντομα, απόλυτα νόμιμα
emails: ένα «ο λογαριασμός μου είναι GR16…» φτάνει 56% με **ένα** IBAN, ένα
«ΑΦΜ: 123456789» φτάνει 64%. Δηλαδή κάθε αίτημα τιμολόγησης θα κατέληγε σε
human triage. Το ποσοστό ενεργοποιείται πλέον μόνο όταν έχουν λογοκριθεί
**τουλάχιστον 150 χαρακτήρες**. Είναι κατώφλι στον αριθμητή, άρα ανεξάρτητο
κλίμακας, και **δεν** αποδυναμώνει το φράγμα: τα `PRIVATE_KEY`,
`MULTIPLE_SECRETS` και `STRUCTURED_DUMP` χτυπούν σε **οποιοδήποτε** μήκος. Το
ποσοστό κυνηγά όγκο (dump), όχι στοχευμένη διαρροή. Το fixture 05 του
`redactor.fixtures.spec.ts` το μετρά ζωντανά: 36 λογοκριμένοι χαρακτήρες σε 95,
δηλαδή 37,9% — πάνω από το κατώφλι του ποσοστού, `degraded` χάρη στους 150.

**Το `PRIORITY` βάζει το `password` πριν το `secret`** — το 1α σβήνει μέχρι το
τέλος γραμμής, το ini pattern του `secret-scanner.ts` μόνο ένα token· έτσι
επιβιώνει το **μεγαλύτερο** span. Ίδια λογική βάζει το `key-block` πρώτο και το
`entropy` τελευταίο: το πιο αδύναμο σήμα δεν επιτρέπεται να κλέψει span από hit
με checksum.

### Το module είναι security boundary

Τα `common/text/redactor.ts`, `secret-scanner.ts`, `entropy.ts`, `greek-ids.ts`,
`luhn.ts`, `homoglyphs.ts` και το `NormalizeStage` είναι **σύνορο ασφαλείας**.
Κάθε αλλαγή τους θέλει review, ανεξάρτητα από μέγεθος: μια «μικρή διόρθωση» σε
regex μπορεί να σταματήσει να πιάνει μια ολόκληρη κατηγορία χωρίς να σπάσει
κανένα test. Ένα task που βρίσκει bug εδώ **το αναφέρει, δεν το διορθώνει**
μόνο του.

Το acceptance του συνόρου δεν είναι τα unit tests αλλά το
`apps/api/src/common/text/redactor.fixtures.spec.ts`: 14 fixtures αληθινών
ελληνικών emails που περνούν την πλήρη αλυσίδα, και για **καθένα** δύο
assertions που δεν εξαρτώνται από pattern — καμία γνωστή μυστική τιμή στην
έξοδο, και κανένα πεδίο κανενός hit που να κουβαλά τιμή. Αυτά πιάνουν ό,τι δεν
προβλέψαμε· ένα `toBe(...)` ελέγχει μόνο ό,τι ξέραμε να γράψουμε.

### Πώς προστίθεται νέο pattern

1. **Test πρώτα**, στο spec της μονάδας: `secret-scanner.spec.ts` για μυστικό
   χωρίς λέξη-κλειδί, `greek-ids.spec.ts` για αναγνωριστικό με checksum,
   `entropy.spec.ts` για allowlist. Δες το κόκκινο.
2. Το pattern πάει στο **αρχείο της στρώσης του**, όχι στον `redactor.ts`:
   ο `redactor.ts` ορχηστρώνει, δεν συσσωρεύει regex. Εξαίρεση: patterns που
   απαιτούν λέξη-κλειδί δίπλα (στρώση 1α/2) ζουν στον `redactor.ts` γιατί
   χρειάζονται το `fold()`.
3. Νέος `RedactionType` → **υποχρεωτικά** εγγραφή στο `PLACEHOLDER_PREFIX` και
   θέση στο `PRIORITY`. Το `PRIORITY.indexOf()` επιστρέφει `-1` για άγνωστο
   τύπο, δηλαδή ο νέος τύπος θα κέρδιζε **κάθε** επικάλυψη σιωπηλά. (Το
   `PLACEHOLDER_PATTERN` δεν υπάρχει πια — δες D26.)
4. Αν ο νέος τύπος μετράει ως «μυστικό» για το `MULTIPLE_SECRETS`, μπαίνει και
   στο `SECRET_TYPES`.
5. Fixture στο `redactor.fixtures.spec.ts` με την τιμή στη λίστα `secrets` — και
   ένα **negative** fixture που αποδεικνύει τι δεν σβήνει.
6. `pnpm test` πράσινο, και ενημέρωση αυτής της ενότητας αν το κενό αλλάζει.

## D26 — Ο placeholder guard φεύγει: κανένα security control δεν παίρνει την παράμετρό του από το κείμενο που ελέγχει

Ο `redactor.ts` του D25 κρατούσε έναν **placeholder guard**: πριν από κάθε
σάρωση υπολόγιζε τα διαστήματα που έμοιαζαν με ήδη λογοκριμένο κείμενο
(`PLACEHOLDER_PATTERN` → `[SECRET_1]`, `[IBAN_1]`, `[CARD_1]`, …) και η
`resolveOverlaps()` πετούσε **ολόκληρο** κάθε span που ακουμπούσε σε τέτοιο
διάστημα. Σκοπός του ήταν το idempotency: ένα δεύτερο πέρασμα πάνω σε ήδη
λογοκριμένο κείμενο να μη γεννά νέα hits.

### Γιατί ήταν fail-open

Ο guard υπολογιζόταν από το **μη έμπιστο input** — το ίδιο το email του πελάτη.
Τίποτα δεν ξεχώριζε ένα placeholder που παρήγαγε ο redactor από ένα κυριολεκτικό
`[SECRET_1]` που πληκτρολόγησε ο αποστολέας. Άρα ο αποστολέας μπορούσε να
δηλώσει ο ίδιος ποια κομμάτια του κειμένου του δεν σαρώνονται:

- `κωδικός: [SECRET_1]hunter2A!` έδινε `safe`, μηδέν hits, και ο κωδικός έφευγε
  αυτούσιος. Η στρώση 1β δεν έσωζε τίποτα: το token είναι κάτω από τα 20
  χαρακτήρα του `MIN_SECRET_LENGTH`.
- Επειδή η `blockReasonFor()` έτρεχε πάνω στα **post-guard** spans, έπεφτε μαζί
  και το φράγμα: `PRIVATE_KEY`, `MULTIPLE_SECRETS` και `MOSTLY_SENSITIVE`
  εξαρτιόνταν από spans που ο επιτιθέμενος μπορούσε να εξαφανίσει. Ένα private
  key block με `[SECRET_1]` κολλημένο σε κάθε γραμμή base64 έδινε `safe` και
  ολόκληρο το κλειδί αυτούσιο. Μόνο το `STRUCTURED_DUMP` επιβίωνε, γιατί η
  `isStructuredDump()` κοιτά το **raw** κείμενο.
- Downstream η ζημιά ήταν πλήρης: χωρίς `blocked`, το `NormalizeStage` έγραφε
  `ctx.redactedText = body.text` αυτούσιο, ο classifier το έστελνε στο
  OpenRouter και το `writeAudit()` το κατέγραφε **μόνιμα** στο
  `classification_audit.redactedInput`. Τα κενά `redactionHits` έσβηναν και το
  tag `contains-credentials` του D6.

Ίσχυε το ίδιο για το **θέμα**, που περνά από την ίδια συνάρτηση.

### Γιατί το idempotency δεν άξιζε αυτή την επιφάνεια επίθεσης

Τα μόνα production call sites της `redact()` είναι δύο, και τα δύο στο
`NormalizeStage`: `redact(normalized.text)` και `redact(ctx.summary.subject)`.
**Καμία διαδρομή δεν ξαναδίνει λογοκριμένη έξοδο ως είσοδο.** Το idempotency
ασκούνταν αποκλειστικά από τα tests. Δηλαδή ο guard δεν προστάτευε τίποτα στην
παραγωγή, ενώ η είσοδός του ήταν 100% ελεγχόμενη από τον επιτιθέμενο: ένα
control με μηδενικό όφελος και ολική ζημιά.

Ο guard καταργήθηκε ολόκληρος — `PLACEHOLDER_PATTERN`, `findPlaceholders()` και
η παράμετρος `protectedRanges` της `resolveOverlaps()`. Dead code σε security
module είναι παγίδα για τον επόμενο που θα το ξαναχρησιμοποιήσει.

Ο έλεγχος προτεραιότητας μέσα στην `resolveOverlaps()` (`accepted.some(...)`)
**μένει ως έχει**: εκεί το span που πετιέται είναι πάντα καλυμμένο από άλλο span
που έγινε δεκτό, άρα δεν μένει ποτέ ακάλυπτο κείμενο.

### Τι κάνει τώρα ένα δεύτερο πέρασμα

Το `password: [SECRET_1]` σε δεύτερο πέρασμα ξαναπιάνει το `[SECRET_1]` ως τιμή
(έχει ψηφίο, άρα περνά τη `looksLikeSecret`) και το αντικαθιστά πάλι με
`[SECRET_1]`. Δηλαδή **το κείμενο παραμένει σταθερό, τα hits όχι**. Τα tests
προσαρμόστηκαν σε αυτό, γιατί το «μηδέν hits» δεν είναι ιδιότητα ασφαλείας — το
«καμία μυστική τιμή δεν επανεμφανίζεται» είναι. Ήταν λάθος test, όχι λάθος
κώδικας: το `it('δεν ξανασβήνει placeholder ως τιμή κωδικού')` απαιτούσε ρητά
`hits: []` για είσοδο `password: [SECRET_1]`, δηλαδή κωδικοποιούσε την ίδια την
ευπάθεια ως προσδοκία.

### Ο κανόνας που μένει

**Κανένα security control δεν παίρνει την παράμετρό του από το κείμενο που
ελέγχει.** Ένα φίλτρο του οποίου το εύρος το ορίζει η ίδια η είσοδος δεν είναι
φίλτρο· είναι διακόπτης στα χέρια του αποστολέα. Ό,τι αποφασίζει «αυτό δεν
σαρώνεται» πρέπει να προέρχεται από τον κώδικα ή από έμπιστο context, ποτέ από
το untrusted κείμενο.

Δεύτερη μορφή του ίδιου κανόνα, που ήδη τηρείται: το δέντρο fail-closed κοιτά
όπου μπορεί το **raw** κείμενο (`isStructuredDump(text)`, `isMostlySensitive`
πάνω στο κείμενο εισόδου), όχι ό,τι επέζησε από ενδιάμεσα φίλτρα. Το
`key-block` είναι πρώτο στο `PRIORITY`, οπότε κανένα άλλο span δεν μπορεί να το
εκτοπίσει και το `PRIVATE_KEY` δεν εξαρτάται από επικαλύψεις.

## D27 — Η θερμοκρασία του μοντέλου είναι 0, όχι το default 1.0 του API

Το `OpenRouterClient.complete()` δεν όριζε ποτέ `temperature` στο αίτημα προς
το `chat.completions.create`, οπότε ίσχυε σιωπηλά το default του OpenAI-
συμβατού endpoint — `1.0`. Σε ζωντανό τρέξιμο αυτό αποδείχθηκε πρόβλημα: έξι
emails πανομοιότυπα (ίδιο template ειδοποίησης ανανέωσης domain, διέφεραν μόνο
στο όνομα domain και στο order id) πήραν αντιφατικές αποφάσεις — 5×
`isSupportRequest:false` (confidence 0.97–0.99) και 1× `isSupportRequest:true`
(confidence 0.94), που άνοιξε λανθασμένο ticket στο Zoho Desk.

### Γιατί δεν φταίει το prompt

Το prompt (`prompt.ts`) καλύπτει ρητά αυτή την περίπτωση — λέει καθαρά ότι οι
αυτόματες ειδοποιήσεις δεν είναι αιτήματα υποστήριξης. Έξι κλήσεις με το ίδιο
prompt και ουσιαστικά το ίδιο περιεχόμενο δεν πρέπει να διαφωνούν μεταξύ τους·
όταν διαφωνούν, η αιτία είναι η δειγματοληψία, όχι η οδηγία.

### Γιατί το `strict: true` δεν βοηθάει εδώ

Το `response_format: json_schema` με `strict: true` εγγυάται ότι η απάντηση θα
**έχει τη μορφή** που ζητήθηκε — τα σωστά πεδία, τους σωστούς τύπους. Δεν
εγγυάται τίποτα για **ποια τιμή** θα βάλει το μοντέλο σε αυτά τα πεδία. Ένα
μοντέλο με temperature 1.0 μπορεί να επιστρέψει έγκυρο, well-formed JSON με
`isSupportRequest:true` σε ένα πέρασμα και `isSupportRequest:false` στο
επόμενο, πάνω στο ίδιο ακριβώς input — και τα δύο θα περάσουν το ίδιο schema
validation. Μορφή και περιεχόμενο είναι δύο διαφορετικές εγγυήσεις· το D10
κάλυψε την πρώτη, όχι τη δεύτερη.

### Γιατί 0 και όχι κάποια ενδιάμεσα τιμή

Η ταξινόμηση ενός email δεν είναι δημιουργικό κείμενο — είναι απόφαση με
συνέπειες (ticket ή όχι, ποιο τμήμα, ποια προτεραιότητα). Ίδια είσοδος πρέπει
να δίνει **ίδια** απόφαση, ανεξάρτητα από πότε ή πόσες φορές τρέχει η
ταξινόμηση. Οποιαδήποτε τιμή πάνω από 0 εισάγει τυχαιότητα σε μια απόφαση που
αφορά αίτημα πραγματικού πελάτη — δεν υπάρχει σενάριο στο domain αυτό όπου η
«δημιουργικότητα» της απάντησης είναι επιθυμητή.

### Γιατί είναι ρύθμιση, όχι σταθερά στον κώδικα

`openRouterTemperature` μπαίνει στο `SETTINGS_DEFINITION` (group `openRouter`),
default `0`, εύρος `0–2` (το εύρος του ίδιου του OpenAI-συμβατού API), χωρίς
`restartRequired`. Ζει ως ρύθμιση και όχι ως hardcoded `0` στον client για τον
ίδιο λόγο που ζουν εκεί τα κατώφλια εμπιστοσύνης: αν χρειαστεί ποτέ πείραμα —
π.χ. να δοκιμαστεί αν μια μικρή θερμοκρασία αλλάζει την ποιότητα σε άλλες
κατηγορίες — γίνεται από το UI ρυθμίσεων, χωρίς deploy, και καταγράφεται στο
ιστορικό ρυθμίσεων σαν κάθε άλλη αλλαγή.

### Ανάγνωση fail-safe, ποτέ `undefined`

Ο `OpenRouterClient` διαβάζει την τιμή από το ίδιο settings snapshot που ήδη
έπαιρνε ανά κλήση και στέλνει `0` όποτε η τιμή λείπει ή δεν είναι έγκυρος
αριθμός. Ένα `undefined` εδώ θα ήταν ισοδύναμο με το να μην το ορίσουμε καθόλου
— το SDK θα παρέλειπε το πεδίο και θα ξαναϊσχύε σιωπηλά το default `1.0` του
API, δηλαδή θα επανεμφανιζόταν ακριβώς το πρόβλημα που αυτή η απόφαση λύνει.

## D28 — Κανόνες τακτοποίησης των SKIPPED: λίστα ρυθμίσεων, το LLM επιλέγει, η έκβαση ανά κανόνα

Το D24 δίνει στα SKIPPED **μία** έκβαση: όλα στον ίδιο φάκελο ή με την ίδια
ετικέτα. Αλλά τα «όχι-tickets» δεν είναι μία κατηγορία: τα διαφημιστικά
θέλουν φάκελο-και-διαβασμένο (θόρυβος), τα ενημερωτικά για προγραμματισμό
θέλουν ετικέτα «Programming» (χρήσιμα, μένουν στη θέση τους). Ο χειριστής
πρέπει να μπορεί να ορίσει **όσους κανόνες θέλει**, χωρίς deploy.

### Οι κανόνες είναι δεδομένα, όχι κώδικας — το μοτίβο του D20 αυτούσιο

Νέα ρύθμιση `zohoMailSkippedRules` — λίστα από
`{ key, label, description, disposition, folderId?, labelId?, markAsRead }`.
Όπως τα τμήματα (D20): το **ταίριασμα είναι σημασιολογικό** και το κάνει το
LLM μέσα στην **ίδια** κλήση ταξινόμησης — το schema και το prompt αποκτούν
`skippedRule` (enum από τα `key` + τιμή `none`) και `skippedRuleConfidence`
όταν η λίστα δεν είναι κενή. Καμία δεύτερη κλήση, μηδενικό επιπλέον κόστος.

Το μοντέλο βλέπει `key` και `description`, ποτέ Zoho IDs. Η μετάφραση
`key` → φάκελος/ετικέτα γίνεται deterministic στο act stage, από το **ίδιο**
immutable snapshot (D17). Το `none` είναι δεσμευμένη τιμή — το validation
απορρίπτει κανόνα με `key: 'none'`.

Ντετερμινιστικοί matchers (λίστες αποστολέων, λέξεις-κλειδιά) **δεν**
προστίθενται: ό,τι εκφράζεται ντετερμινιστικά καλύπτεται ήδη από τα
`dropSenders`/`blockedDomains`, και μια δεύτερη μηχανή κανόνων θα ήταν
δεύτερη πηγή αλήθειας για το ίδιο ερώτημα.

### Κενή λίστα σημαίνει «όπως πριν»

Default `[]`, `required: false`. Χωρίς κανόνες, schema, prompt και έκβαση
είναι **ακριβώς** ό,τι ήταν — το feature είναι opt-in, κανένα υπάρχον
περιβάλλον δεν αλλάζει συμπεριφορά. `PROMPT_VERSION` → `v3`.

### Η έκβαση του κανόνα υπερισχύει της προεπιλογής — μόνο για SKIP

Στο `disposeOf`, ένα SKIP που κουβαλά `skippedRuleKey` παίρνει την έκβαση
του κανόνα του (δικά του disposition/folderId/labelId)· χωρίς κλειδί ισχύει
το `zohoMailSkippedDisposition` όπως σήμερα. Τα NEEDS_REVIEW και τα ticketed
δεν αγγίζονται — οι κανόνες αφορούν **μόνο** ό,τι το σύστημα αποφάσισε να μην
γίνει ticket.

Κλειδί που δεν αντιστοιχεί σε κανόνα του snapshot → **fallback στην
προεπιλεγμένη έκβαση** με warning `SKIPPED_RULE_NOT_FOUND`, όχι εξαίρεση.
Διαφορετικό από το `DepartmentMismatchError` του D20 σκόπιμα: εκεί το λάθος
τμήμα είναι μη αναστρέψιμο ticket σε λάθος ουρά, εδώ η λάθος τακτοποίηση
ενός email που **σωστά** δεν έγινε ticket είναι πλήρως ανακτήσιμη — και ένα
`NEEDS_REVIEW` για χάρη της θα ξόδευε ανθρώπινο μάτι σε θόρυβο.

### Η αβεβαιότητα του ταιριάσματος δεν ανεβάζει το μήνυμα σε άνθρωπο

Νέο κατώφλι `llmSkippedRuleConfidenceThreshold` (default `0.7`, ίδιο μοτίβο
με τα υπάρχοντα). Κάτω από αυτό —ή με `skippedRule: none`— το μήνυμα μένει
SKIP με την **προεπιλεγμένη** έκβαση. Δεν γίνεται `NEEDS_REVIEW`: η απόφαση
«δεν είναι ticket» έχει ήδη περάσει το δικό της (αυστηρότερο) κατώφλι· εδώ
αμφισβητείται μόνο το συρτάρι, και το λάθος συρτάρι διορθώνεται με ένα κλικ.

### Το `markAsRead` γίνεται ρητή επιλογή ανά κανόνα

Το D24 λέει «σε `label` δεν μπαίνει σήμανση διαβασμένου» — σωστό ως
**προεπιλογή** για μηνύματα που κρατούν την ορατότητά τους. Ένας κανόνας
όμως δηλώνει ρητά «αυτό είναι θόρυβος»: αν ο χειριστής ζητά διαφημιστικά
με ετικέτα **και** διαβασμένα, η απώλεια ορατότητας είναι το ζητούμενο, όχι
παρενέργεια. Στους κανόνες το `markAsRead` (default `false`) κυβερνά πλήρως:
εκτελείται μόνο όταν **όλα** τα σκέλη της έκβασης πέτυχαν — μήνυμα που έμεινε
στο inbox επειδή απέτυχε η μετακίνηση μένει και αδιάβαστο, άρα ορατό. Η
προεπιλεγμένη διαδρομή (χωρίς κανόνα) κρατά αυτούσια τη συμπεριφορά του D24.

### Ό,τι κόβει ο rule engine δεν τακτοποιείται σημασιολογικά

Τα SKIP των κανόνων του engine (`AUTO_SUBMITTED`, `DROP_SENDER`,
`BLOCKED_DOMAIN`) δεν φτάνουν ποτέ στο LLM, άρα παίρνουν την προεπιλεγμένη
έκβαση. Συνειδητό τίμημα: ένα newsletter από `noreply@` κόβεται από το
`dropSenders` **πριν** προλάβει να ταιριάξει στον κανόνα «διαφημιστικά». Ο
μοχλός υπάρχει ήδη και είναι ρύθμιση: όποιος θέλει σημασιολογική τακτοποίηση
και για αυτά, αφαιρεί το πρόθεμα από το `dropSenders` — με το γνωστό κόστος
μιας κλήσης LLM ανά τέτοιο email. Καμία ξεχωριστή κλήση ταξινόμησης «μόνο
για τακτοποίηση» δεν προστίθεται.

### Validation στο σχήμα, όχι στο readiness

Κανόνας με `disposition: move`/`both` χωρίς `folderId`, ή `label`/`both`
χωρίς `labelId`, απορρίπτεται **στο zod** (PUT → 422, άκυρο env JSON →
warning + default όπως κάθε άκυρη ρύθμιση). Το readiness gate **δεν**
αποκτά έλεγχο για τους κανόνες: είναι προαιρετικό feature τακτοποίησης, και
gate που σταματά τον poller επειδή ένας κανόνας δείχνει σε σβησμένο φάκελο
θα κόστιζε περισσότερο από το σφάλμα που προλαβαίνει. Το act stage ήδη
ανέχεται άκυρο στόχο: warning, το μήνυμα μένει ορατό. Για τον ίδιο λόγο το
`verifyFolders` του boot δεν ελέγχει φακέλους κανόνων.

### Ιχνηλασιμότητα

Το `processed_messages` αποκτά προαιρετικό `skippedRuleKey`, ώστε το «γιατί
αυτό το email πήγε εκεί» να απαντιέται από τη Mongo (πηγή αλήθειας), όχι από
τα logs. Γράφεται ό,τι **αποφασίστηκε**, ανεξάρτητα από το αν η έκβαση
πέτυχε — ίδια λογική με το υπάρχον «Mongo πρώτα, έκβαση μετά».

**Το τίμημα:** τρίτη πηγή αλήθειας για το «τι γίνεται με ένα μήνυμα» (μετά
το disposition ανά έκβαση και τα τμήματα), και ένα ακόμη σημείο όπου το
schema του LLM χτίζεται δυναμικά από ρύθμιση. Και τα δύο αγοράζουν το ίδιο
πράγμα: αλλαγή συμπεριφοράς χωρίς deploy, με το ιστορικό ρυθμίσεων να
καταγράφει ποιος άλλαξε τι.

## D29 — Οι εγγραφές στο Desk κλείνουν χωριστά από το shadow mode: δεύτερο boolean, όχι enum λειτουργίας

Το `shadowMode` είναι **ένας** διακόπτης για **δύο** ανεξάρτητα πράγματα: τις
εγγραφές στο Zoho Desk (ticket, σχόλιο, `thread_ticket_map`) και τις μεταβολές
στο Zoho Mail (φάκελος, ετικέτα, σήμανση διαβασμένου). Ή γίνονται όλα, ή
τίποτα. Ο χειριστής όμως θέλει να δει τη διαλογή **στο ίδιο του το inbox**
πριν αρχίσει να παράγει tickets: ένα report με confidence buckets απαντά «τι
θα έκανε το σύστημα», όχι «πώς φαίνεται όταν το κάνει». Ανάμεσα στο «τίποτα
δεν αγγίζεται» και στο «όλα ζωντανά» δεν υπήρχε σκαλί να πατήσει.

Νέα ρύθμιση `deskWritesEnabled` (ομάδα `pipeline`, δίπλα στο `shadowMode`).
Μαζί δίνουν τρία σκαλιά λειτουργίας:

| `shadowMode` | `deskWritesEnabled` | Τι συμβαίνει |
|---|---|---|
| `true` | αδιάφορο | **Παρατήρηση** — η pipeline τρέχει ολόκληρη, τίποτα δεν αγγίζεται έξω |
| `false` | `false` | **Διαλογή στο Mail** — ετικέτες, φάκελοι και κανόνες κανονικά, κανένα ticket |
| `false` | `true` | **Πλήρης λειτουργία** |

### Δεύτερο boolean, γιατί προσθέτει αντί να μεταλλάσσει

Η καθαρότερη σημασιολογικά επιλογή θα ήταν ένα `pipelineMode: shadow |
labelOnly | live`: μία ρύθμιση, τρεις τιμές, καμία σύνθεση στο κεφάλι του
αναγνώστη. Απορρίφθηκε γιατί **αντικαθιστά** πεδίο που διαβάζεται σε έξι
σημεία (act stage δύο φορές, finalize, shadow report, admin API, UI) και είναι
γραμμένο σε **κάθε** υπάρχον document του `processed_messages`. Το enum θα
ζητούσε migration δεδομένων, ταυτόχρονη αλλαγή σε api και web, και μια περίοδο
όπου δύο γραφές της ίδιας έννοιας θα συνυπήρχαν.

Το δεύτερο boolean δεν αγγίζει τίποτα από τα υπάρχοντα: ο shadow guard μένει
ακριβώς εκεί που ήταν, με την ίδια σημασία. Η αντίρρηση «τέσσερις συνδυασμοί
για τρεις καταστάσεις» ισχύει, αλλά ο τέταρτος (`shadow` + ανοιχτές εγγραφές)
είναι **αδιάφορος, όχι επικίνδυνος**: ο shadow guard είναι η πρώτη γραμμή του
`execute()` και κερδίζει πάντα — το `deskWritesEnabled` δεν προλαβαίνει καν να
διαβαστεί ως απόφαση, μόνο ως καταγραφή. Ένα enum αγοράζει καθαρότητα τύπου
πληρώνοντας με μετάλλαξη· η μετάλλαξη κοστίζει περισσότερο.

### Default `true` — το fail-safe σκέλος το κρατά ήδη το `shadowMode`

Ίδιο κλειδί μετάβασης με D20/D28: κενή τιμή σημαίνει «όπως πριν». Default
`false` θα σταματούσε **σιωπηλά** την παραγωγή tickets σε κάθε υπάρχον
περιβάλλον στο επόμενο boot — μια ρύθμιση που κανείς δεν ζήτησε θα έκοβε
αιτήματα πελατών.

Το ίδιο σκεπτικό κάνει και το `isDeskWritesEnabled()` **fail-safe προς την
ενεργή λειτουργία**, ακριβώς αντίστροφα από το `isShadowMode()`: ρύθμιση που
δεν διαβάζεται σημαίνει «κανονική λειτουργία». Η ασυμμετρία δεν είναι
απροσεξία. Το επικίνδυνο σενάριο —εγγραφές που δεν έπρεπε να γίνουν— το φράζει
ήδη ο shadow guard από πάνω, που πέφτει σε shadow σε κάθε αμφιβολία· ό,τι
φτάνει πιο κάτω έχει ήδη άδεια να γράψει. Το ρίσκο που μένει είναι το
αντίστροφο: ένα σιωπηλά κλειστό Desk.

### Ο guard μπαίνει **μετά** το `resolveDepartmentId`

Στο `CREATE_TICKET` ο έλεγχος δεν είναι η πρώτη γραμμή της μεθόδου: η
αντιστοίχιση τμήματος (D20) τρέχει πρώτη, και μόνο μετά κόβεται το I/O. Έτσι η
δοκιμαστική λειτουργία επικυρώνει **πραγματικά** τη ρύθμιση των τμημάτων — ένα
`DepartmentMismatchError` εμφανίζεται στη δοκιμή, όπου κοστίζει ένα
`NEEDS_REVIEW`, αντί να περιμένει την πρώτη μέρα σε production. Το κόστος
είναι μηδέν: καθαρή αναζήτηση σε λίστα του snapshot, χωρίς δίκτυο. Κάτω από τη
γραμμή του guard αρχίζει το I/O, και τίποτα από αυτό δεν εκτελείται. Στο
`APPEND_TO_TICKET` δεν υπάρχει αντίστοιχο να προηγηθεί — το ticket υπάρχει
ήδη, δεν επικυρώνεται τίποτα.

### Το `executed: false` παραμένει συνώνυμο του shadow mode

Το μονοπάτι που κόβεται επιστρέφει `executed: true`. Θα ήταν εύλογο το
αντίθετο —δεν εκτελέστηκε τίποτα στο Desk— αλλά το `executed: false` έχει σε
ολόκληρο το codebase **μία** σημασία: το finalize γράφει `shadowMode:
!executed`, και το shadow report μετρά πάνω σε αυτό το πεδίο. Δεύτερη σημασία
θα δηλητηρίαζε και τα δύο, χαρακτηρίζοντας shadow μηνύματα που όντως άλλαξαν
το Zoho Mail. Και δεν **είναι** shadow: το `disposeOf` τρέχει κανονικά μετά το
finalize — ετικέτα, φάκελος, κανόνας τακτοποίησης, σήμανση διαβασμένου.

Το status μένει επίσης αυτό που ήταν: ένα μήνυμα που θα γινόταν ticket
γράφεται `TICKETED`. Καμία τέταρτη τιμή status — το status λέει τι
**αποφασίστηκε**, όπως και το `skippedRuleKey` του D28.

### Ιχνηλασιμότητα: πεδίο στη Mongo, όχι warning

Το act stage βγάζει `DESK_WRITES_DISABLED` — **το μόνο warning του πίνακα που
δεν είναι αστοχία**, και γι' αυτό δεν αρκεί: τα warnings μένουν στα logs και
δεν γράφονται ποτέ στη Mongo. Χωρίς δεύτερη πηγή, ένα `TICKETED` με
`deskTicketId: null` θα ήταν **για πάντα** αδιάκριτο από αποτυχία του Desk.

Το `processed_messages` αποκτά προαιρετικό `deskWritesEnabled`, γραμμένο από
το finalize **αυτούσιο από το `ActResult`** και ποτέ από τα `ctx.settings`:
μόνο το act stage ξέρει τι ίσχυε τη στιγμή που εκτελούσε, γι' αυτό το πεδίο
του `ActResult` δεν είναι optional και τίθεται σε κάθε μονοπάτι — μαζί και στο
shadow mode, όπου καταγράφει τι ίσχυε χωρίς να έχει προλάβει να μετρήσει.
Χωρίς default στο schema, όπως το `skippedRuleKey`: τα υπάρχοντα documents δεν
αποκτούν πεδίο και δεν χρειάζονται migration· η απουσία διαβάζεται ως `true`
στο admin API, και όντως έτσι ήταν — η ρύθμιση δεν υπήρχε καν όταν γράφτηκαν.
Το UI το δείχνει ως δικό του badge στο Triage Explorer, ποτέ μαζί με το badge
του shadow mode.

### Τι δεν καλύπτει η δοκιμαστική λειτουργία

Δύο κενά, εγγενή στο ότι δεν υπάρχει ticket — όχι bug, και γι' αυτό γραμμένα
ρητά:

- **Το μονοπάτι `APPEND_TO_TICKET` μένει αδοκίμαστο.** Χωρίς ticket δεν
  γράφεται `thread_ticket_map`, οπότε κάθε απάντηση σε νήμα φαίνεται ως νέο
  `CREATE_TICKET`. Η συνέχεια συζήτησης επικυρώνεται μόνο στο τρίτο σκαλί.
- **Η επιλογή τμήματος δεν αποτυπώνεται σε ετικέτα.** Το μήνυμα σημαίνεται ως
  ticketed, όχι ως «ticketed προς Support». Η επιλογή του μοντέλου ελέγχεται
  από το `classification_audit` και το Triage Explorer — η ρύθμιση των
  τμημάτων επικυρώνεται (δες τη θέση του guard), η **ορθότητα** της επιλογής
  διαβάζεται από τη λεπτομέρεια του μηνύματος.

**Το τίμημα:** δύο boolean αντί για μία ρητή κατάσταση λειτουργίας. Ο
αναγνώστης —κώδικας, UI ή άνθρωπος— πρέπει να τα διαβάσει **μαζί** για να
ξέρει τι κάνει το σύστημα, και ο πίνακας των τριών σκαλιών ζει στην τεκμηρίωση
αντί στον τύπο, όπου ο compiler θα τον κρατούσε ειλικρινή. Αν κάποτε
προστεθεί τρίτη διάσταση (π.χ. εγγραφές στο Mail χωριστά από τις ετικέτες), οι
συνδυασμοί γίνονται οκτώ, το enum γίνεται η σωστή απάντηση και αυτή η απόφαση
αναθεωρείται — με το migration που σήμερα αποφύγαμε.

## D30 — Το audit κρατά αυτούσιο το user message που έφυγε στον πάροχο

Το `classification_audit` κρατούσε **ένα** πεδίο κειμένου, το `redactedInput`:
το λογοκριμένο **σώμα**. Στο μοντέλο όμως δεν φεύγει το σώμα — φεύγει ολόκληρο
το user message, με τον αποστολέα **αυτούσιο** (D25, κενό 2), το λογοκριμένο
θέμα, το λογοκριμένο σώμα, μέσα σε οριοθέτες με nonce. Καταγραφόταν δηλαδή το
ένα από τα τρία κομμάτια, και ό,τι περνούσε μέσα από το **θέμα** ήταν αόρατο
σε όποιον ήθελε να ελέγξει τη λογοκρισία.

Δεν είναι ζήτημα πληρότητας, είναι ζήτημα του ίδιου του D25. Το redaction
είναι fail-closed αλλά **τεκμηριωμένα ατελές**: τα κενά 1–16 γράφτηκαν ρητά
ώστε να μη θεωρηθεί ποτέ ότι το module πιάνει ό,τι δεν πιάνει. Ένα σύστημα με
γραμμένα κενά χρειάζεται τρόπο να τα δει κανείς **στην πράξη** — σε ένα
συγκεκριμένο μήνυμα, ένα συγκεκριμένο πρωί — όχι μόνο στη λίστα. Και ο έλεγχος
έχει νόημα μόνο πάνω σε ό,τι στάλθηκε, όχι πάνω σε ό,τι κρατήσαμε από αυτό.

### Η απόφαση: `sentPrompt`, αυτούσιο όπως στάλθηκε

Το `classification_audit` αποκτά πεδίο `sentPrompt` με το user message
**αυτούσιο**. Αυτούσιο σημαίνει κυριολεκτικά αυτούσιο: μαζί με τη γραμμή
οδηγίας, τον nonce και τους δύο οριοθέτες. Δεν αποθηκεύεται μια δική μας
ανασύνθεση των πεδίων («αποστολέας ήταν αυτός, θέμα εκείνο»), γιατί αυτό που
ελέγχεται είναι **τι είδε ο πάροχος**, όχι τι νομίζουμε ότι του δώσαμε. Ένας
οριοθέτης που ξέφυγε από το `escapeDelimiterLike()` φαίνεται μόνο στο
πραγματικό κείμενο.

Γι' αυτόν ακριβώς τον λόγο γράφεται το **ίδιο** string που δόθηκε στο
`client.complete` (`prompt.user`), ποτέ δεύτερο χτίσιμο: μια δεύτερη κλήση στο
`buildClassificationPrompt()` θα παρήγαγε άλλον nonce, και το ιστορικό θα
έδειχνε κείμενο που δεν στάλθηκε ποτέ — αληθοφανές, και λάθος. Το test το
κλειδώνει συγκρίνοντας το `sentPrompt` με το `user` που πήρε πράγματι ο client.

Το πεδίο έχει `default: ''` και **καμία migration, καμία backfill** — ίδιο
μοτίβο με το `settingsVersion` και το `deskWritesEnabled` (D29). Στο wire
(`ClassificationAuditView`) δεν είναι ποτέ `undefined`: το `toAuditView()`
διαβάζει `audit.sentPrompt ?? ''`, ώστε ούτε το endpoint να πέφτει για τις
παλιές εγγραφές ούτε το UI να χειρίζεται τρίτη κατάσταση.

### Γιατί δεν αποθηκεύεται το system μέρος

Το system prompt **δεν** κρατιέται, και δεν είναι παράλειψη. Χτίζεται
αποκλειστικά από ρυθμίσεις — τη λίστα τμημάτων (D20) και τη λίστα κανόνων
τακτοποίησης (D28) — και **καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί**·
αυτή είναι η ίδια η εγγύηση απομόνωσης που κάνει τον nonce να δουλεύει. Ό,τι
χρειάζεται για να ταυτοποιηθεί εκ των υστέρων υπάρχει ήδη στην ίδια εγγραφή:
`promptVersion` και `settingsVersion`. Το να αποθηκευόταν θα διπλασίαζε το
μέγεθος του document για να επαναλάβει, ανά μήνυμα, κείμενο που αλλάζει μόνο
όταν το αλλάξει άνθρωπος.

### Γιατί γράφεται και όταν η κλήση απέτυχε

Στο μονοπάτι του σφάλματος (timeout, δικτυακή αστοχία, 5xx) το `sentPrompt`
γράφεται **γεμάτο**, δίπλα σε κενό `rawResponse` και `parsedResult: null`. Το
κείμενο **έφυγε** στον τρίτο πάροχο· η απάντηση είναι που δεν ήρθε. Αν το audit
έγραφε κενό επειδή «δεν έγινε κλήση», θα έλεγε ψέματα ακριβώς εκεί που ο
χειριστής έχει τον μεγαλύτερο λόγο να ρωτήσει τι στάλθηκε.

Κενό `sentPrompt` σημαίνει λοιπόν ένα πράγμα και μόνο: **τίποτα δεν χτίστηκε
και τίποτα δεν έφυγε**. Δύο περιπτώσεις — ο circuit breaker ήταν ανοιχτός
(`NO_CALL`, το prompt δεν κατασκευάστηκε καν), ή η εγγραφή είναι παλαιότερη από
το T72. Τρίτη περίπτωση δεν υπάρχει: όταν ο redactor μπλοκάρει το κείμενο
(D25, `CONTENT_BLOCKED_SENSITIVE`) ο classifier γυρίζει πριν από κάθε εγγραφή,
οπότε δεν υπάρχει καν audit document — ένα άδειο χρονολόγιο, όχι ένα κενό πεδίο.

### Η συμμετρία με το D25

Το «Threat model» του D25 όριζε ως προστατευόμενα assets το prompt προς τον
τρίτο πάροχο **και** το `classification_audit.redactedInput`, με την
αιτιολογία ότι «το κανάλι διαρροής είναι το ίδιο για τα δύο, γιατί ό,τι
στέλνεται καταγράφεται». Η πρόταση ήταν σχεδόν αληθής: στέλνονταν τρία
κομμάτια, καταγραφόταν ένα. Μετά το T72 είναι κυριολεκτικά αληθής — τα δύο
assets έχουν το ίδιο περιεχόμενο. Το κείμενο του D25 ενημερώθηκε στα δύο
σημεία που το έλεγαν (Threat model και κενό 1), χωρίς να ξαναγραφτεί: τα κενά
είναι ιστορικό, όχι draft.

### Τι μεγαλώνει και τι όχι

Τι μεγαλώνει: ο **αποστολέας** — που φεύγει αυτούσιος στον πάροχο ως ρητή
απόφαση (D25, κενό 2: ονόματα, emails και domains δεν αφαιρούνται, έχουν
νομική βάση και είναι χρήσιμα στην ταξινόμηση) — αποθηκεύεται τώρα και δεύτερη
φορά, μαζί με το λογοκριμένο θέμα που δεν αποθηκευόταν καθόλου. Το **σώμα**
αποθηκεύεται δύο φορές, αφού το `redactedInput` μένει ως έχει: είναι ό,τι
έχουν οι εγγραφές πριν το T72 και ό,τι δείχνει το UI όταν το `sentPrompt`
είναι κενό. Το να έσβηνε θα ήταν migration πάνω σε append-only collection —
ακριβώς αυτό που αποφεύγει κάθε προηγούμενη απόφαση σχήματος.

Τι **δεν** μεγαλώνει: καμία νέα κατηγορία δεδομένων δεν φεύγει προς τα έξω. Το
`sentPrompt` δεν αλλάζει ούτε ένα byte από ό,τι στέλνεται στο OpenRouter — μόνο
από ό,τι **φαίνεται** μετά. Η αλλαγή είναι στην ορατότητα, όχι στην έκθεση.

**Το τίμημα:** διπλή αποθήκευση του σώματος σε append-only collection χωρίς
TTL, και ένα πεδίο που εξ ορισμού είναι το **πιο ευαίσθητο του document** — αν
το redaction αστοχήσει, η απόδειξη της αστοχίας κάθεται δίπλα στην αστοχία, για
πάντα. Το ίδιο ίσχυε ήδη για το `redactedInput`: εδώ μεγαλώνει η επιφάνεια, δεν
αλλάζει το είδος του ρίσκου. Και δεν αγοράζεται καμία δυνατότητα πέρα από την
ανάγνωση — δεν υπάρχει αναζήτηση μέσα στο `sentPrompt`, δεν υπάρχει εξαγωγή,
δεν υπάρχει διαγραφή. Ένα ευαίσθητο δεδομένο που θα βρεθεί εκεί είναι
περιστατικό των κενών του D25, και το ξέρουμε πλέον αντί να μην το ξέρουμε.

## D31 — Οι προτεραιότητες γίνονται δεδομένα ρύθμισης (αναθεώρηση του D13)

Το D13 έκλεισε το `priority` σε `z.enum(['Normal', 'Medium', 'High'])` επειδή
το discovery έδειξε ότι **αυτό** δέχεται το picklist του demo org: ό,τι παράγει
το LLM πάει αυτούσιο στο Desk, χωρίς μεταφραστικό στρώμα. Η απόφαση ήταν σωστή
και μένει σωστή — για **ένα** org.

Το `priority` όμως δεν είναι σταθερά του Zoho Desk: είναι picklist που κάθε
οργανισμός παραμετροποιεί. Ένα org με `Low | Normal | Urgent`, ή με ελληνικά
labels, ή με πέντε σκαλιά, θα απέρριπτε κάθε ticket που φτιάχνει αυτό το app —
ακριβώς το σφάλμα που το D13 απέτρεψε για τη μία περίπτωση που ήξερε. Και η
μετάβαση demo → production (D14) είναι ακριβώς η στιγμή που αλλάζει το org.

Η λύση είναι το μοτίβο του D20 (τμήματα) και του D28 (κανόνες τακτοποίησης):
**η λίστα είναι δεδομένα, όχι κώδικας.** Νέα ρύθμιση `zohoDeskPriorities`,
λίστα `PriorityMapping {key, label, description, zohoPriority}`. Το μοντέλο
βλέπει μόνο τα `key` και τις περιγραφές τους, ποτέ την τιμή του Desk· η
αντιστοίχιση `key` → `zohoPriority` γίνεται στο `act` stage, όπως το
`resolveDepartmentId`.

### Κενή λίστα σημαίνει «όπως πριν»

Το κλειδί της μετάβασης, τρίτη φορά με το ίδιο σχήμα. Με κενή λίστα το enum
που βλέπει το μοντέλο είναι **ακριβώς** το `CLASSIFICATION_PRIORITIES` του D13,
η γραμμή του prompt είναι η ίδια, και το `act` στέλνει την τιμή αυτούσια. Κανένα
υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά χωρίς ρητή ενέργεια ανθρώπου, και το
D13 παραμένει η **προεπιλογή** — δεν καταργείται, γίνεται η μία περίπτωση μιας
γενικότερης.

### Γιατί επικυρώνεται ζωντανά, σε αντίθεση με το D28

Οι κανόνες τακτοποίησης του D28 δέχτηκαν ρητά να μην επικυρώνονται οι στόχοι
τους (folder/label IDs): λάθος id γίνεται ορατό ως warning στο `act`. Εδώ η
απόφαση είναι η αντίθετη, για δύο λόγους. Πρώτον, η πηγή αλήθειας **υπάρχει
ήδη** και είναι φθηνή: το `organizationFields?module=tickets` επιστρέφει το
picklist ολόκληρο σε μία κλήση (το ίδιο endpoint που παρήγαγε το D13, ήδη στο
`scripts/zoho-discover.mjs`). Δεύτερον, η αποτυχία δεν είναι διακοσμητική: λάθος
`zohoPriority` δεν χαλάει τη σήμανση ενός μηνύματος, **απορρίπτει το
`createTicket`** — κάθε ticket, μέχρι να το προσέξει άνθρωπος.

Ισχύει το D19 χωρίς έκπτωση: μπλοκάρει μόνο το βέβαιο όχι (`PRIORITY_NOT_IN_ORG`,
422, με το `key` της άκυρης γραμμής). Αν το endpoint είναι unreachable, γράφεται
`warn` και το PUT περνά.

### Γιατί ασυμφωνία σημαίνει NEEDS_REVIEW, όχι fallback

Αν το μοντέλο γυρίσει `key` εκτός λίστας, το `act` πετά `PriorityMismatchError`
και το μήνυμα πάει σε ανθρώπινο έλεγχο — ίδια συμπεριφορά με το
`DepartmentMismatchError` του D20. Η εναλλακτική (σιωπηλή πτώση στην πρώτη τιμή
ή σε προεπιλογή) θα εισήγαγε ρύθμιση που δεν χρειάζεται και θα έκρυβε το μόνο
πράγμα που η ασυμφωνία σημαίνει: ότι το μοντέλο **αγνόησε το structured
output** (το γνωστό τίμημα του D10). Αυτό είναι ήδη λόγος review, όχι λόγος να
μαντέψουμε.

### Γιατί δεν προστίθεται `priorityConfidence`

Το `department` έχει κατώφλι βεβαιότητας γιατί λάθος τμήμα βάζει το ticket σε
ουρά που κανείς δεν κοιτά. Λάθος προτεραιότητα διορθώνεται με ένα κλικ και δεν
κρύβει τίποτα. Ένα πεδίο παραπάνω στο schema κοστίζει tokens σε κάθε κλήση και
δεν αγοράζει καμία απόφαση — το `priority` δεν πυροδοτεί κανένα gate.

**Το τίμημα:** το `priority` παύει να είναι σταθερά που ο compiler ελέγχει και
γίνεται τιμή που ο χειριστής πληκτρολογεί. Ένα τυπογραφικό στο `zohoPriority`
φράζει τη δημιουργία tickets — γι' αυτό ακριβώς μπαίνει το ζωντανό validation,
που όμως καλύπτει μόνο τη στιγμή του PUT: αν κάποιος αλλάξει το picklist από το
Desk **μετά**, το app δεν το μαθαίνει μέχρι την πρώτη αποτυχία. Και το caching
prefix του prompt αποκτά τρίτη πηγή μεταβολής (D20, D28, τώρα D31) — πάντα με
ανθρώπινη ενέργεια, ποτέ ανά email.

### Ο τύπος οφείλει να λέει την αλήθεια

Το T77 ανακάλυψε τη συνέπεια στον compiler: το `ClassificationResult.priority`
του `packages/shared` δηλώνει `ClassificationPriority`, δηλαδή το picklist του
D13, ενώ σε runtime η τιμή είναι πλέον ένα `key` της ρύθμισης. Η πρώτη
υλοποίηση το γεφύρωσε με `as unknown as` μέσα στο `priorityField()`.

Αυτό δεν μένει. Ένα cast που κρύβει τη διαφορά είναι χειρότερο από έναν
πλατύτερο τύπο: ο compiler σταματά να ελέγχει **και** ισχυρίζεται ότι ελέγχει.
Το `department` του D20 έλυσε το ίδιο ακριβώς πρόβλημα με `string` — το
`priority` ακολουθεί.

Το `CLASSIFICATION_PRIORITIES` και ο τύπος `ClassificationPriority` **μένουν**:
είναι η προεπιλογή του D13, αυτό που παράγει το schema με κενή λίστα, και η
τιμή που χτίζει το prompt. Παύουν απλώς να είναι ο τύπος του πεδίου στο wire
contract και στο `CreateTicketInput`.

## D32 — Το `confidence` είναι βεβαιότητα για την απάντηση, όχι πιθανότητα να είναι ticket

Σε ζωντανό τρέξιμο ένα καθαρά διαφημιστικό newsletter πήρε:

```json
{
  "isSupportRequest": false,
  "confidence": 0.1,
  "reasoning": "Το μήνυμα είναι διαφημιστικό και δεν περιλαμβάνει αίτημα υποστήριξης.",
  "skippedRule": "newsletter",
  "skippedRuleConfidence": 1,
  "departmentConfidence": 0
}
```

Το μοντέλο ήταν απολύτως σίγουρο ότι **δεν** είναι αίτημα υποστήριξης —
κατηγορηματικό `reasoning`, `skippedRuleConfidence: 1` — αλλά έγραψε
`confidence: 0.1`, σαν να κωδικοποιούσε «10% πιθανότητα να είναι αίτημα
υποστήριξης» αντί για «πόσο σίγουρος είμαι για την τιμή `false` που έδωσα».
Στο `decideFromClassification` (`classifier.service.ts:403-421`) το
`isSupportRequest: false` ενεργοποιεί το `llmNotSupportConfidenceThreshold`
(0.85 στο `apps/api/.env`)· `0.1 >= 0.85` αποτυγχάνει πριν καν εξεταστεί το
`skippedRule`, και η απόφαση πέφτει σε `NEEDS_REVIEW / LOW_CONFIDENCE`. Το
newsletter καταλήγει σε ανθρώπινο έλεγχο αντί να τακτοποιηθεί αυτόματα — και ο
χρήστης το ανέφερε ως επαναλαμβανόμενο.

### Γιατί δεν φταίει ο κώδικας απόφασης

Το `decideFromClassification` κάνει ακριβώς αυτό που πρέπει να κάνει ένα
κατώφλι βεβαιότητας: απορρίπτει αποφάσεις με χαμηλό `confidence`,
ανεξαρτήτως τιμής του `isSupportRequest`. Το ελάττωμα δεν είναι στο πώς
διαβάζεται το `confidence` — είναι στο τι **σημαίνει** η τιμή που παράγει το
μοντέλο. Ο κώδικας υποθέτει σωστά ότι `confidence` = «βεβαιότητα για την
απάντηση»· το prompt δεν το έλεγε ρητά, και το μοντέλο διάβασε «πιθανότητα να
είναι αίτημα υποστήριξης» — μια εύλογη αλλά ανάποδη ανάγνωση μιας διφορούμενης
γραμμής.

### Γιατί ήταν αόρατο στα tests

Κάθε test στο `classifier.service.spec.ts` και στο `prompt.spec.ts` έδινε ήδη
**συνεπή** τιμή `confidence` — υψηλή όταν η αναμενόμενη απόφαση ήταν σίγουρη,
χαμηλή όταν έπρεπε να πέσει σε review, ανεξαρτήτως αν το `isSupportRequest`
ήταν `true` ή `false`. Κανένα test δεν παρήγαγε ποτέ (ούτε καν μέσω fixture)
τον συνδυασμό «`isSupportRequest: false` με μεγάλη βεβαιότητα εκφρασμένη ως
`confidence` κοντά στο 0» — δηλαδή ακριβώς το σχήμα της ανάποδης ανάγνωσης.
Η διφορούμενη διατύπωση της γραμμής του prompt δεν είχε πώς να σπάσει
κάποιο test, γιατί κανένα test δεν εξέταζε τη *σημασιολογία* της οδηγίας,
μόνο ότι ο κώδικας ερμηνεύει σωστά μια τιμή που του δίνεται ήδη έτοιμη.

### Τι αλλάζει

Μία γραμμή στο `buildSystemPrompt()` (`prompt.ts:124`), στην ενότητα «ΤΙ
ΚΡΙΝΕΙΣ». Λέει πλέον ρητά ότι το `confidence` αφορά τη βεβαιότητα για την
**τιμή** που δόθηκε στο `isSupportRequest`, όχι πιθανότητα να είναι αίτημα·
δίνει ρητό παράδειγμα (`isSupportRequest: false` με `confidence: 0.95` όταν
είναι σίγουρο διαφημιστικό/newsletter/αυτόματη ειδοποίηση)· και διευκρινίζει
ότι χαμηλό `confidence` σημαίνει αποκλειστικά «δεν ξέρω αν είναι ή δεν είναι»,
δηλαδή πραγματικά ασαφές μήνυμα. Ο κώδικας απόφασης (`classifier.service.ts`)
δεν αλλάζει — ήταν ήδη σωστός.

Μαζί, `PROMPT_VERSION` `v4` → `v5`. Άλλαξε η **σημασία** ενός πεδίου του
συμβολαίου, όχι μόνο η διατύπωση: μια ταξινόμηση με `v4` και μια με `v5`
μπορούν να δώσουν αντίθετο `confidence` για το ίδιο email. Χωρίς το bump, το
`findLatestClassification` θα επαναχρησιμοποιούσε σε επανάληψη μια απόφαση που
βγήκε με την ανάποδη ανάγνωση, και το audit δεν θα ξεχώριζε τα «πριν» από τα
«μετά».

## D33 — Το NEEDS_REVIEW αποκτά ενέργειες χειριστή· το read-only του D23 παίρνει τη ρητή εξαίρεσή του

Το D23 όρισε την v1 του UI ως read-only και πρόβλεψε το μέλλον της: «κάθε
τέτοια πράξη (replay, approve, re-classify) θέλει δικές της αποφάσεις
(idempotency, συνέπεια με φακέλους D16) και δική της φάση». Αυτή είναι εκείνη
η φάση (Φάση 16). Το υπόλοιπο D23 **δεν** αλλάζει: το UI εξακολουθεί να
διαβάζει μόνο το read-model της Mongo, καμία κλήση Zoho ανά προβολή, κανένα
σώμα email.

Ο λόγος ύπαρξης: η φιλοσοφία του έργου στέλνει κάθε αμφιβολία σε
`NEEDS_REVIEW` — αλλά το `NEEDS_REVIEW` σήμερα είναι αδιέξοδο. Ο χειριστής
βλέπει την απόφαση στο Triage Explorer και μετά ανοίγει το Zoho για να κάνει
με το χέρι ό,τι το σύστημα ήξερε σχεδόν να κάνει μόνο του. Ένα σύστημα που
παράγει ουρά ανθρώπινου ελέγχου οφείλει να δίνει και τα εργαλεία να αδειάζει.

### Τρεις ενέργειες, μόνο πάνω σε NEEDS_REVIEW

| Ενέργεια | Τι κάνει | Ελάχιστο σκαλί λειτουργίας (D29) |
|---|---|---|
| **approve** | Δημιουργεί το ticket με τα πεδία της κρίσης του LLM προσυμπληρωμένα και επεξεργάσιμα | `shadowMode: false` **και** `deskWritesEnabled: true` |
| **dismiss** | Κλείνει το μήνυμα ως `SKIPPED` και εφαρμόζει το disposition των SKIPPED | `shadowMode: false` |
| **rerun** | Ξαναπερνά το μήνυμα από την pipeline με φρέσκο snapshot ρυθμίσεων και **φρέσκια** κρίση LLM | κανένα — η pipeline σέβεται μόνη της τα σκαλιά |

Μόνο σε `NEEDS_REVIEW`, όχι σε κάθε status: ένα `TICKETED` έχει ήδη ticket
(η ακύρωσή του είναι πράξη στο Desk, όχι εδώ) και ένα `SKIPPED` ξαναγίνεται
ορατό μέσα από το rerun αν ποτέ χρειαστεί — αλλά αυτά είναι μελλοντικές
αποφάσεις. Η v1 λύνει το αδιέξοδο, δεν χτίζει γενικό μηχανισμό διόρθωσης.

### Idempotency: η μετάβαση status είναι το κλείδωμα

Κάθε ενέργεια εκτελείται μέσα από **conditional update** στο
`processed_messages`: η μετάβαση γίνεται μόνο αν το τρέχον status είναι
`NEEDS_REVIEW` (`findOneAndUpdate` με το status στη συνθήκη). Δεύτερο αίτημα —
διπλό κλικ, δύο καρτέλες, retry — βρίσκει το status αλλαγμένο και παίρνει
`409`, δεν εκτελεί τίποτα δεύτερη φορά. Δεν χρειάζεται κατανεμημένο lock: η
Mongo δίνει την ατομικότητα και το status είναι ήδη η πηγή αλήθειας.

Η σειρά μέσα στο approve αντιγράφει το act/finalize: πρώτα οι εγγραφές στο
Desk (contact → ticket → `thread_ticket_map`), μετά το status στη Mongo, και
**τελευταία** η σήμανση του email (disposition) — η αποτυχία της οποίας δεν
αναιρεί το status, όπως ακριβώς στο finalize stage. Αν η δημιουργία ticket
αποτύχει, το μήνυμα μένει `NEEDS_REVIEW` με το σφάλμα καταγεγραμμένο στο
ίχνος — ορατή αποτυχία, όχι μισοτελειωμένη κατάσταση.

### Το approve διαβάζει μία φορά ζωντανά το Mail — η δεύτερη εξαίρεση του D23

Το σώμα του email δεν αποθηκεύεται πουθενά (D23, D30 — by design), αλλά το
ticket χρειάζεται σώμα. Το approve κάνει λοιπόν **μία** ζωντανή ανάγνωση από
το Zoho Mail τη στιγμή της ενέργειας — content και συνημμένα, μέσα από τα
υπάρχοντα `ZohoMailClient` methods και το ίδιο normalization με το pipeline —
και μετά γράφει στο Desk. Είναι η δεύτερη ρητή εξαίρεση στο «καμία κλήση Zoho
από το UI» του D23, με τα ίδια χαρακτηριστικά με την πρώτη (discovery):
on-demand, μετά από ρητή ανθρώπινη ενέργεια, ποτέ ανά προβολή σελίδας. Στόχος
ισοδυναμίας: το ticket που παράγει το approve είναι απαράλλακτο από ticket που
θα παρήγαγε το act stage — ίδιο σώμα, ίδια tags, ίδια πολιτική συνημμένων. Αν
το μήνυμα έχει εν τω μεταξύ διαγραφεί από το Mail, το approve αποτυγχάνει
ορατά (`502` με αιτία)· δεν δημιουργείται ticket χωρίς περιεχόμενο.

### Το ίχνος: `operatorActions[]` και `decisionPath: 'OPERATOR'`

Το `processed_messages` αποκτά append πίνακα `operatorActions[]` —
`{action, at, params, outcome, error?}` — και κάθε απόφαση που προκύπτει από
ενέργεια χειριστή γράφεται με νέο `decisionPath: 'OPERATOR'` στο wire
contract. Χωρίς αυτό, ένα ticket που ενέκρινε άνθρωπος θα ήταν αδιάκριτο από
ticket που έκρινε το LLM — και το «κάθε απόφαση αναπαραγώγιμη» θα έσπαγε
ακριβώς στις αποφάσεις που πήρε άνθρωπος. Δεν υπάρχει χρήστης/όνομα στο ίχνος:
το web δεν έχει authentication (D22), άρα «ο χειριστής» είναι ένας. Όταν
αποκτήσει login, το πεδίο ποιος συμπληρώνεται — δική του απόφαση, τότε.

Το approve δέχεται διορθώσεις πάνω στην κρίση του LLM (category, department
key, priority key) και τις γράφει στο ίχνος ως `params`. Η μετάφραση key →
Zoho τιμή γίνεται με τους **ίδιους** resolvers του act stage
(`resolveDepartmentId`, `resolvePriority`) — key εκτός λίστας απορρίπτεται με
`422` στη στιγμή του αιτήματος, ποτέ σιωπηλή πτώση (D20, D31).

### Τα σκαλιά λειτουργίας δεν παρακάμπτονται — ούτε από άνθρωπο

Σε `shadowMode: true` το approve και το dismiss απαντούν `422` με ρητή αιτία:
το shadow mode σημαίνει «τίποτα προς τα έξω», και μια ρητή ανθρώπινη εντολή
δεν είναι εξαίρεση αλλά ακριβώς το είδος trap που το single control point του
act stage υπάρχει για να αποτρέπει — δύο σημεία που γράφουν προς το Zoho με
διαφορετική ερμηνεία του ίδιου διακόπτη. Ίδια λογική για το approve με
`deskWritesEnabled: false`. Το UI δείχνει τα κουμπιά ανενεργά **με εξήγηση**,
αλλά ο guard ζει στο API — το UI δεν είναι σύνορο.

Το rerun επιτρέπεται σε κάθε σκαλί: δεν γράφει τίποτα προς τα έξω το ίδιο —
βάζει ξανά το μήνυμα στην ουρά και η pipeline εφαρμόζει ό,τι επιτρέπει το
τρέχον σκαλί, όπως για κάθε άλλο μήνυμα.

### Το rerun παρακάμπτει ρητά το replay store

Το llm stage διαβάζει το `classification_audit` ως replay store
(`findLatestClassification`) και δεν ξαναρωτά το μοντέλο — με το `model`
σκόπιμα εκτός φίλτρου. Ένα rerun που δεν το ξέρει αυτό θα επέστρεφε την
αποθηκευμένη απόφαση και θα κατέληγε στο ίδιο `NEEDS_REVIEW` — ένα κουμπί που
φαινομενικά δουλεύει και δεν κάνει τίποτα. Γι' αυτό:

- Το rerun job φέρει flag `forceFreshClassification` στο payload· το llm stage
  το σέβεται και προσπερνά το replay store — **μόνο** γι' αυτό το πέρασμα. Το
  audit παραμένει append-only: η νέα κρίση γράφεται δίπλα στην παλιά, τίποτα
  δεν σβήνεται.
- Το BullMQ κάνει dedup στο `jobId` και τα completed jobs μένουν 24 ώρες
  (`removeOnComplete: {age: 86_400}`) — ένα rerun με το ίδιο
  `mail-<messageId>` θα αγνοούνταν **σιωπηλά**. Το rerun jobId παίρνει
  αύξοντα: `mail-<messageId>-rerun-<n>`, με το `n` από το μήκος του
  `operatorActions[]`.
- Η μετάβαση status για το rerun είναι `NEEDS_REVIEW → CLAIMED`, ώστε το
  in-flight πέρασμα να φαίνεται ως αυτό που είναι και το conditional update
  να κλειδώνει διπλά rerun όπως τις άλλες ενέργειες.

### Το τίμημα

Το UI παύει να είναι καθαρά read-only, σε ένα web χωρίς authentication (D22).
Όσο όλα δένουν σε localhost η επιφάνεια δεν αλλάζει ουσιαστικά — ο ίδιος
άνθρωπος με πρόσβαση στη θύρα είχε ήδη το `PUT /admin/settings`, που αλλάζει
τη συμπεριφορά **όλων** των μηνυμάτων· τώρα αποκτά και ενέργειες σε ένα-ένα.
Η έκθεση εκτός localhost όμως γίνεται ακόμη πιο ανεπίτρεπτη, και η απόφαση
authentication (που το D17/D22 ανέβαλαν) πλησιάζει. Δεύτερο τίμημα: το approve
αντιγράφει τη σειρά εκτέλεσης του act/finalize σε δεύτερο σημείο του κώδικα —
όχι τη λογική (οι resolvers και οι clients επαναχρησιμοποιούνται), αλλά την
ορχήστρωση· μια μελλοντική αλλαγή στη σειρά πρέπει να γίνει και στα δύο.

### Αποκλίσεις της υλοποίησης (T81–T83)

Η υλοποίηση ακολούθησε τα παραπάνω, με τρία σημεία όπου είτε αποσαφήνισε
κάτι που η απόφαση άφηνε ασαφές, είτε απέκλινε ρητά:

1. **Η σειρά μέσα στο approve δεν είναι κυριολεκτικά «πρώτα Desk, μετά Mongo
   status»**, όπως έγραφε η παράγραφος «Idempotency» πιο πάνω. Επειδή η
   μετάβαση status είναι η ίδια το κλείδωμα idempotency, γράφεται **πρώτη**:
   conditional update `NEEDS_REVIEW → TICKETED` με μια εγγραφή `PENDING` στο
   `operatorActions[]`. Μετά ακολουθούν contact → ticket → `thread_ticket_map`
   στο Desk· αποτυχία **πριν** υπάρξει ticket κάνει ρητό rollback του status σε
   `NEEDS_REVIEW`, με τον κωδικό στο ίχνος. Το `decisionPath: 'OPERATOR'` και
   το `deskTicketId` γράφονται σε **δεύτερο**, ξεχωριστό update μετά την
   επιτυχή δημιουργία ticket — όχι μαζί με τη μετάβαση: αν κάτι αποτύχει πριν
   από εκεί, το μήνυμα επιστρέφει σε `NEEDS_REVIEW` χωρίς να αφήνει πίσω του
   `decisionPath` που αντιστοιχεί σε απόφαση που τελικά δεν πάρθηκε.
2. **Γνωστό κενό στην «ισοδυναμία με το act stage»** που περιγράφει η ενότητα
   πιο πάνω: μια **νέα** επαφή Desk παίρνει ως επώνυμο το local part της
   διεύθυνσης email, γιατί το `processed_messages` δεν αποθηκεύει `fromName`.
   Το act stage κάνει το ίδιο όταν το header δεν έδινε όνομα — η απόκλιση δεν
   είναι bug του approve, είναι προϋπάρχον κενό που κληρονομεί αντί να λύνει.
3. **Το rerun, όταν το `queue.add` αποτυγχάνει, απαντά `200` με
   `outcome: FAILED` και `error: QUEUE_UNAVAILABLE`**, και επαναφέρει το
   μήνυμα σε `NEEDS_REVIEW` — **όχι** `502` όπως οι αντίστοιχες αποτυχίες
   Mail/Desk του approve. Συνειδητή απόκλιση: το rerun δεν σταμάτησε σε
   εξωτερικό σύστημα του Zoho αλλά στην ίδια την ουρά, και ο χειριστής βλέπει
   «δοκιμάστηκε, απέτυχε» ως κανονική απάντηση της ενέργειας, όχι ως gateway
   error.

## D34 — Replay lab: κάθε αλλαγή prompt/μοντέλου δοκιμάζεται πάνω στο χθες πριν αγγίξει το αύριο

Δύο ζωντανά incidents — το D27 (temperature 1.0, αντιφατικές αποφάσεις σε
πανομοιότυπα emails) και το D32 (το `confidence` διαβαζόταν ανάποδα) —
ανακαλύφθηκαν στην παραγωγή, από τις συνέπειές τους. Και τα δύο θα τα είχε
δείξει ένα offline ξανατρέξιμο πάνω σε πραγματικά ιστορικά μηνύματα. Το D30
αποθηκεύει το `sentPrompt` αυτούσιο ακριβώς για αναπαραγωγιμότητα — αυτή η
απόφαση το αξιοποιεί: ένα **replay lab** που ξανατρέχει την ταξινόμηση πάνω σε
ιστορικά audit records με υποψήφιο μοντέλο/θερμοκρασία/κατώφλια/λίστες, και
δείχνει ποιες αποφάσεις θα άλλαζαν.

### Τι ξανατρέχει και τι όχι: classification-only, από το `sentPrompt`

Το replay χτίζει το system prompt από το **υποψήφιο** snapshot (τρέχουσες
ρυθμίσεις συγχωνευμένες με τα overrides του πειράματος) και στέλνει ως user
message το αποθηκευμένο `sentPrompt` **αυτούσιο**. Ξανατρέχει δηλαδή το
κομμάτι llm → decide, με το decide ως pure επανυπολογισμό πάνω στα υποψήφια
κατώφλια.

**Δεν** ξανατρέχει fetch/normalize/redact — το raw σώμα δεν αποθηκεύεται
πουθενά (D23/D30, by design) και δεν θα αποθηκευτεί για χάρη του replay.
Ρητό όριο: αλλαγές στο redaction ή στο normalization **δεν** αξιολογούνται
από το replay lab· γι' αυτές υπάρχουν τα fixtures του D25. Δεύτερο ρητό όριο:
το replay τρέχει πάντα τον **τρέχοντα** κώδικα prompt (το `PROMPT_VERSION`
του build) — δεν υπάρχει τρόπος να τρέξει παλιός κώδικας. Η σύγκριση είναι
πάντα «τι αποφασίστηκε τότε» έναντι «τι θα αποφάσιζε το τώρα».

Επιλέξιμα μόνο τα audit records με μη κενό `sentPrompt` (μετά το T72). Τα
υπόλοιπα **μετρώνται και εμφανίζονται** ως μη αναπαράξιμα — ποτέ σιωπηλή
παράλειψη· ένα run που λέει «έλεγξα 300» ενώ προσπέρασε 40 είναι ψέμα.

### Πλήρης απομόνωση από την παραγωγή

Το replay είναι πείραμα και δεν επιτρέπεται να αφήσει δαχτυλιά στην παραγωγή:

- **Καμία εγγραφή προς Zoho** — δεν φτάνει ποτέ στο act. Δομικά, όχι με flag:
  ο executor του replay δεν έχει καν τους Zoho clients στα dependencies του.
- **Καμία μετάλλαξη** σε `processed_messages`, `classification_audit`,
  `thread_ticket_map`. Τα αποτελέσματα ζουν σε δικές τους collections:
  `replay_runs` (το πείραμα: φίλτρα, candidate config, κατάσταση, μετρητές)
  και `replay_results` (ένα ανά μήνυμα: παλιά απόφαση, νέα απόφαση, diff,
  usage). Το `replay_results` **δεν** αντιγράφει το `sentPrompt` — δείχνει το
  audit record με reference· καμία νέα μόνιμη αποθήκη λογοκριμένου κειμένου
  (κενό 1 του D25 δεν αποκτά τρίτο αντίτυπο).
- **Το replay store του llm stage μένει ανέγγιχτο** και προς τις δύο
  κατευθύνσεις: ο replay executor δεν διαβάζει το `findLatestClassification`
  (θα επέστρεφε την παλιά απόφαση και το πείραμα θα συνέκρινε το χθες με το
  χθες) και δεν γράφει στο `classification_audit` (θα δηλητηρίαζε το replay
  store της παραγωγής με αποφάσεις πειράματος).
- **Δικό του circuit breaker instance.** Ένα πείραμα με χαλασμένο μοντέλο δεν
  επιτρέπεται να ανοίξει τον breaker της παραγωγής και να στείλει τα ζωντανά
  emails σε `NEEDS_REVIEW`. Και αντίστροφα: ανοιχτός breaker παραγωγής δεν
  μπλοκάρει το πείραμα.
- **Δική του BullMQ ουρά** (`replay`, concurrency 1) στο ίδιο Redis. Το
  triage queue έχει προτεραιότητα εξ ορισμού επειδή το replay σειριοποιείται
  σε έναν worker — τα ζωντανά emails δεν περιμένουν ποτέ πίσω από πείραμα.

### Το κόστος είναι ορατό πριν ξεκινήσει

Κάθε run κοστίζει πραγματικά tokens σε πραγματικό πάροχο. Πριν την εκκίνηση,
το API επιστρέφει προεπισκόπηση: πόσα μηνύματα ταιριάζουν στα φίλτρα, πόσα
είναι επιλέξιμα, και εκτίμηση tokens από τα αποθηκευμένα `usage` των αρχικών
κλήσεων. Hard cap μηνυμάτων ανά run ως **σταθερά στον κώδικα** (`REPLAY_MAX_MESSAGES = 500`)
— όχι ρύθμιση, για τον ίδιο λόγο που τα κατώφλια του D25 δεν είναι ρυθμίσεις:
ένα όριο κόστους/ασφαλείας που χαλαρώνει από τη φόρμα δεν είναι όριο. Το
candidate config επικυρώνεται με τους ίδιους ελέγχους του PUT settings
(per-key, D19) — με πρώτο τον έλεγχο ότι το υποψήφιο μοντέλο έχει
`structured_outputs` (D10), αλλιώς το run θα παρήγαγε 500 zod failures και θα
το χρέωνε κιόλας.

### Το τίμημα

Το `sentPrompt` ξαναφεύγει προς τρίτο πάροχο — ενδεχομένως προς **άλλο**
μοντέλο/upstream από αυτό που το είδε αρχικά. Το threat model του D25 δεν
αποκτά νέο asset (ό,τι φεύγει έχει ήδη φύγει και κάθεται μόνιμα στο audit),
αλλά ο κύκλος των παρόχων που το βλέπουν μπορεί να πλατύνει με ένα κλικ του
χειριστή. Αυτό είναι αποδεκτό — το replay υπάρχει ακριβώς για να δοκιμάζονται
άλλα μοντέλα — αλλά γράφεται ρητά: το replay lab είναι κανάλι εξόδου
λογοκριμένου περιεχομένου, ισοδύναμο με το ζωντανό pipeline. Δεύτερο τίμημα:
οι συγκρίσεις across `PROMPT_VERSION` δεν είναι ελεγχόμενο πείραμα — ανάμεσα
στο «τότε» και στο «τώρα» μπορεί να άλλαξαν και ρυθμίσεις και κώδικας· το
run καταγράφει `promptVersion` και `settingsVersion` και των δύο πλευρών ώστε
η ανάγνωση να ξέρει τι συγκρίνει, αλλά δεν μπορεί να απομονώσει τη μεταβλητή.
Τρίτο: μία ακόμη ουρά, ένας worker και δύο collections — μόνιμη επιφάνεια
υποδομής για λειτουργία που τρέχει σπάνια.

### Αποκλίσεις της υλοποίησης (T86–T90)

Η υλοποίηση ακολούθησε τα παραπάνω. Δέκα σημεία όπου είτε αποσαφήνισε κάτι
που η απόφαση άφηνε ανοιχτό, είτε απέκλινε ρητά, και ένα γνωστό όριο που
προκύπτει άμεσα από το «κανένα resume/cancel στη v1»:

1. **Ο executor επιστρέφει, ο processor γράφει.** Το `ReplayResult` το γράφει
   ο `replay.processor.ts`, όχι ο `ReplayExecutor`: μόνο ο processor ξέρει και
   τη γραμμή σφάλματος (ο executor μπορεί να πετάξει), και ένας γραφέας
   σημαίνει ένα αναλλοίωτο — δεν υπάρχουν δύο σημεία που θα μπορούσαν να
   γράψουν διαφορετική εκδοχή του ίδιου αποτελέσματος.
2. **Το `CompletionRequest` του `OpenRouterClient` δέχεται προαιρετικά
   `model`/`temperature`.** Ο client διάβαζε μοντέλο και θερμοκρασία μόνο από
   τον `SettingsService`· χωρίς αυτή την προσθήκη το candidate μοντέλο του
   πειράματος θα απαιτούσε είτε πείραγμα των ζωντανών ρυθμίσεων είτε δεύτερη
   υλοποίηση της κλήσης OpenRouter. Additive, όχι αλλαγή συμπεριφοράς: το
   ζωντανό pipeline δεν τα περνά ποτέ, οπότε συνεχίζει να διαβάζει από τις
   ρυθμίσεις όπως πριν· ο κανόνας του D27 (θερμοκρασία 0 by default) ισχύει
   και μέσα στο override.
3. **Ο replay breaker δεν έχει δική του μετρική.** Το `triage_circuit_breaker_open`
   περιγράφει την παραγωγή· αν το ενημέρωνε και το πείραμα, ένα χαλασμένο
   candidate μοντέλο υπό δοκιμή θα φαινόταν στο dashboard σαν βλάβη
   παραγωγής. Η κατάσταση του πειράματος ζει στους μετρητές του `replay_runs`
   (`failed`), ορατή στο UI του run — όχι στο `/metrics`.
4. **Το `decision.reason` δεν συγκρίνεται στο diff.** Το corpus entry (η
   παλιά απόφαση) δεν κουβαλά αποθηκευμένο λόγο — το `classification_audit`
   κρατά την ταξινόμηση, όχι το reasoning του decide· μια εφευρεμένη σύγκριση
   θα ήταν χειρότερη από καμία. Ο νέος λόγος γράφεται ολόκληρος στο
   `newDecision.outcome.reason` του result. Πεδία που **συγκρίνονται** για το
   `changed`/`changedFields`: `isSupportRequest`, `category`, `department`,
   `priority`, `skippedRule`, `decision.kind`. Παλιές εκβάσεις
   `CLAIMED`/`CLASSIFIED`/`FAILED` δεν συγκρίνονται — δεν εκφράζουν έκβαση
   ταξινόμησης.
5. **Ο processor ξαναδιαβάζει το corpus από τα φίλτρα του run**, όχι
   παγωμένη λίστα ids αποθηκευμένη στη δημιουργία — το `replay_runs.filters`
   είναι η πηγή αλήθειας, ξαναϋπολογίζεται στο άνοιγμα του job. Τίμημα:
   μηνύματα που ήρθαν ανάμεσα σε preview/create και την πραγματική εκτέλεση
   μπαίνουν κι αυτά στο corpus, το run μπορεί να επεξεργαστεί λίγα παραπάνω
   απ' όσα έδειξε η προεπισκόπηση.
6. **Η «ορατή σημείωση» του ψαλιδισμένου `limit`** (όταν ο χειριστής ζητά
   πάνω από `REPLAY_MAX_MESSAGES`) είναι το ίδιο το ψαλιδισμένο
   `filters.limit` που γράφεται στο αποθηκευμένο run, συν ένα `warn` log —
   όχι νέο πεδίο στο wire contract. Το run λέει ό,τι έτρεξε στην
   πραγματικότητα, το log εξηγεί γιατί διαφέρει από το αίτημα.
7. **Όλα τα validation failures του replay API είναι `422`**, με ένα κοινό
   σχήμα σφάλματος: `{statusCode, message, errors?: [{param, message}]}`, με
   `param` σε μορφή διαδρομής (π.χ. `overrides.temperature`,
   `overrides.model`). Ο έλεγχος `structured_outputs` (D10) τρέχει **μόνο**
   στο `create` — το `preview` καλείται επανειλημμένα καθώς ο χειριστής
   πειράζει φίλτρα και μια δικτυακή κλήση ανά προεπισκόπηση δεν αγοράζει
   τίποτα· τα χρήματα ξοδεύονται μόνο στο create.
8. **Το `GET /admin/replay/:id/results` κάνει join προς `processed_messages`**
   (`$lookup` **μετά** το `$limit` της σελιδοποίησης, με whitelist
   projection) ώστε κάθε γραμμή του diff να έχει θέμα και αποστολέα χωρίς να
   χρειάζεται δεύτερο round-trip από το UI. Το `message` του wire μπορεί να
   είναι `null` — το αρχικό μήνυμα μπορεί να έχει διαγραφεί ή να μην
   ταιριάζει πια (σπάνιο, αλλά όχι απαγορευμένο).
9. **Η σύνοψη tokens στο UI είναι της σελίδας**, δηλωμένη ρητά ως τέτοια
   (`tokens σε αυτή τη σελίδα`) — οι μετρητές του run δεν κρατούν άθροισμα
   tokens, άρα δεν υπάρχει σύνολο run να δειχτεί χωρίς να υπολογιστεί εκ των
   υστέρων πάνω σε όλα τα results.
10. **Η preview «ξοδεύεται»**: κάθε αλλαγή φίλτρου ή override στη φόρμα, και
    κάθε επιτυχές `create`, ξανακλείνει το κουμπί εκτέλεσης μέχρι νέο
    `preview` — δεν υπάρχει «τρέξε ξανά με την τελευταία γνωστή
    προεπισκόπηση». Σκόπιμο: μια προεπισκόπηση κόστους που δεν αντιστοιχεί
    πια στα τρέχοντα φίλτρα δεν είναι προεπισκόπηση.

**Γνωστό όριο:** ένα run που κόπηκε σε σκληρό τερματισμό (crash του process,
`docker kill`, deploy στη μέση εκτέλεσης) μένει `RUNNING` για πάντα — δεν
υπάρχει resume ούτε cancel στη v1 (ρητή απόφαση πιο πάνω). Αυτό το run
ενεργό μπλοκάρει **κάθε επόμενο πείραμα**: το `POST /admin/replay` απαντά
`409` όσο υπάρχει run σε `PENDING`/`RUNNING`. Ο χειριστής βγαίνει από αυτό
μόνο παρεμβαίνοντας απευθείας στη Mongo — αλλάζοντας το status του
κολλημένου run σε `FAILED` (ή διαγράφοντάς το). Άμεση συνέπεια του σχεδιασμού
v1, όχι bug· γράφεται εδώ και στο runbook ως γνωστή κατάσταση με τη λύση της,
όχι ως υπόσχεση μελλοντικού cancel/resume.

> **Αναθεωρήθηκε από το D35** (2026-08-01): το γνωστό όριο έπαψε να απαιτεί
> χειροκίνητη παρέμβαση στη Mongo. Ο reaper κλείνει μόνος του το κολλημένο
> run· ο κανόνας «κανένα resume, κανένα cancel χειριστή» μένει ως έχει.

## D35 — Η κατάσταση ενός run έχει προθεσμία: reaper αντί για mongosh

Το D34 άφησε ρητά έξω το resume και το cancel, και σωστά: ένα πείραμα που
κόπηκε στη μέση δεν αξίζει μηχανισμό συνέχισης — ξανατρέχεις το run. Αυτό που
δεν είχε προβλεφθεί είναι η **αλληλεπίδραση** του κενού με το `409` του T89:
επειδή ένα run σε `PENDING`/`RUNNING` μπλοκάρει κάθε επόμενο, ένα run που
κόλλησε δεν χάνει τον εαυτό του — **παγώνει ολόκληρο το εργαλείο**, για πάντα,
μέχρι κάποιος ανοίξει `mongosh`. Το τίμημα δεν είναι το χαμένο πείραμα· είναι
ότι το replay lab παύει να υπάρχει την επόμενη φορά που θα το χρειαστείς, και
το μαθαίνεις τη στιγμή που βιάζεσαι.

### Η απόφαση: λήξη προθεσμίας, όχι ακύρωση

Περιοδικός reaper, στο μοτίβο του claim reaper του D9: κάθε run που δεν έδειξε
πρόοδο πάνω από ένα κατώφλι κλείνει σε `FAILED` με ρητή αιτία. Δεν είναι
cancel (κανείς δεν το ζήτησε) ούτε resume (τίποτα δεν συνεχίζεται) — είναι
παραδοχή ότι ένα run χωρίς πρόοδο είναι νεκρό. Ο κανόνας του D34 μένει
ανέπαφος: ο χειριστής εξακολουθεί να μην έχει κουμπί ακύρωσης, και κανένα run
δεν ξαναπιάνεται από εκεί που έμεινε.

Το heartbeat υπάρχει ήδη και δεν χρειάζεται νέο πεδίο: το `replay_runs` έχει
`timestamps: true`, και ο processor κάνει `$inc` μετρητών ανά μήνυμα — άρα το
`updatedAt` προχωρά όσο το run προχωρά. Δύο καταστάσεις θερίζονται, με
διαφορετικό σκεπτικό η καθεμία: `RUNNING` χωρίς πρόοδο (ο worker πέθανε στη
μέση) και `PENDING` που δεν ξεκίνησε ποτέ (το job χάθηκε από το Redis — flush,
χαμένο connection, ουρά που καθαρίστηκε).

### Ο reaper παίρνει την τελευταία λέξη, και ο processor το σέβεται

Οι μεταβάσεις είναι ήδη conditional, οπότε ο reaper δεν μπορεί να πατήσει
πάνω σε ζωντανή μετάβαση. Αλλά προκύπτει νέα κατάσταση που πρέπει να
χειριστεί ρητά: αν ο reaper κλείσει ένα run και ο worker του **ζει ακόμη**
(αργούσε, δεν είχε πεθάνει), ο worker θα συνεχίσει να γράφει `replay_results`
και μετρητές σε ένα run που είναι πια `FAILED`, και στο τέλος το `markDone`
του θα αποτύχει σιωπηλά. Γι' αυτό ο processor ελέγχει την κατάσταση του run
μέσα στον βρόχο και σταματά όταν δεν είναι πια `RUNNING`: ο reaper έχει την
τελευταία λέξη, και η εγκατάλειψη είναι ορατή στο log, όχι σιωπηλή.

### Το τίμημα

**False positive.** Ένα ζωντανό run που αργεί περισσότερο από το κατώφλι
σκοτώνεται ενώ δούλευε. Δύο αντίμετρα: το κατώφλι είναι πολλαπλάσιο του
χειρότερου ρεαλιστικού διαστήματος χωρίς πρόοδο (HTTP timeout επί τις
προσπάθειες του client, όχι διάρκεια ολόκληρου του run — η πρόοδος μετριέται
ανά μήνυμα), και ο έλεγχος του processor περιορίζει τη ζημιά σε «το run
τερματίστηκε νωρίς», ποτέ σε αλλοιωμένα αποτελέσματα. Το κατώφλι μένει
**σταθερά στον κώδικα**, όπως το `REPLAY_MAX_MESSAGES` του D34: δεν είναι
όριο κόστους, αλλά είναι παράμετρος που κανείς δεν έχει λόγο να αλλάξει από
φόρμα, και κάθε ρύθμιση είναι επιφάνεια που πρέπει να επικυρωθεί.

**Ένα `FAILED` run από reaper δεν ξεχωρίζει στο UI** από run που απέτυχε
μόνο του — και δεν πρέπει· η αιτία του γράφεται στο `error`, που η σελίδα του
run δείχνει ήδη πλήρες (T90). Καμία αλλαγή στο wire contract.

### Τα πραγματικά νούμερα (T92, 2026-08-01)

Ό,τι το D35 άφησε στο «διάλεξε τιμή» πήρε τιμή κατά την υλοποίηση:

- **`REPLAY_RUNNING_STALE_MS = 15 λεπτά`.** Υπολογισμός: μία κλήση `complete`
  ανά μήνυμα, `OPENROUTER_TIMEOUT_MS` (30s default) × 3 προσπάθειες
  (`1 + OPENROUTER_MAX_RETRIES=2`) + backoff ≈ 91s χειρότερο διάστημα χωρίς
  πρόοδο. Τα 15 λεπτά είναι ~10× αυτό και αντέχουν ακόμη και τριπλάσιο
  timeout χωρίς να θερίσουν ζωντανό run.
- **`REPLAY_PENDING_STALE_MS = 10 λεπτά`** — δεύτερη σταθερά, δικό της
  σκεπτικό: ένα `PENDING` run δεν κάνει τίποτα που μπορεί να αργήσει (το
  `409` εγγυάται ότι δεν υπάρχει άλλο μπροστά του, ο worker το πιάνει σε
  δευτερόλεπτα). Το μόνο νόμιμο διάστημα αναμονής είναι restart/deploy· μετά
  τα 10 λεπτά το job δεν αργεί, **λείπει**.
- **Cron κάθε 5 λεπτά** (`ReplayReaperService`, ίδιο μοτίβο με τον claim
  reaper) → μέγιστη πραγματική καθυστέρηση ανίχνευσης **20 λεπτά** για
  `RUNNING`, **15** για `PENDING`. Αυτός είναι ο αριθμός που βλέπει ο
  χειριστής στο runbook ως «πόσο περιμένω», όχι το σκέτο κατώφλι.
- **Η προθεσμία ξαναελέγχεται μέσα στο update**: το `failStale` φιλτράρει σε
  `status` **και** `updatedAt < olderThan` — αν το run ξύπνησε ανάμεσα στην
  ανίχνευση και τη μετάβαση, δεν αγγίζεται.
- **Ο έλεγχος εγκατάλειψης του processor γίνεται ανά μήνυμα**, πριν από κάθε
  κλήση executor — μία ανάγνωση ενός πεδίου (~1ms) απέναντι σε έως N-1
  πραγματικές χρεώσιμες κλήσεις παρόχου σε ήδη νεκρό run. Όταν σταματά:
  `warn` και έξοδος χωρίς `markDone`/`markFailed` (την αιτία την έχει ήδη
  γράψει ο reaper).
- **Κανένα index** σε `{status, updatedAt}` — λίγα δεκάδες documents, ένα
  ερώτημα ανά 5 λεπτά, ενώ το index θα συντηρούνταν σε κάθε `$inc`.
- **`REAP_BATCH_LIMIT = 20`** — κανονικά ο reaper βρίσκει το πολύ ένα run· το
  όριο υπάρχει μόνο κατά του unbounded query, όπως στον claim reaper.
- Ο `ReplayReaperService` ζει στο `apps/api/src/replay/`, όχι στο ingestion —
  άλλο domain από τον claim reaper του D9. Το `ScheduleModule` είναι global,
  οπότε το `@Cron` δουλεύει από το `ReplayModule` χωρίς αλλαγή στο
  `app.module.ts` πέρα από ένα σχόλιο που έλεγε ότι το ingestion είναι το
  μοναδικό module με χρονισμένη δουλειά.

## D36 — Ο claim reaper ρωτά την ουρά πριν θερίσει· ο worker εγκαταλείπει νεκρό μήνυμα

Το D9 έβαλε τον claim reaper για ένα συγκεκριμένο κενό: το `claim()` προηγείται
του `queue.add()`, οπότε ένα crash ανάμεσά τους αφήνει μήνυμα `CLAIMED` για
πάντα, χωρίς job που να το δουλέψει. Ο reaper το βρίσκει από το `updatedAt` και
το ξαναβάζει στην ουρά.

Το κατώφλι όμως («`CLAIMED` πάνω από `claimReaperStaleMinutes`») δεν μετρά αυτό
που ο reaper νομίζει ότι μετρά. Μετρά **wall-clock από την τελευταία εγγραφή**,
ενώ το ερώτημα που τον ενδιαφέρει είναι «υπάρχει ακόμη κάποιος που δουλεύει
αυτό το μήνυμα;». Τα δύο συμπίπτουν μόνο όσο ο χρόνος του ρολογιού και ο χρόνος
του process τρέχουν μαζί.

### Το περιστατικό (2026-08-01)

Ένα email LinkedIn (`1785611782002141700`) έγινε `FAILED` με
`attempts: 6 > 5`, ενώ **δεν είχε αποτύχει τίποτα**. Ο φορητός ήταν σε
`Idle/Clamshell Sleep` από τις 20:31, με darkwake ~2 δευτερολέπτων κάθε 15–17
λεπτά. Ο poller πρόλαβε να κάνει claim στο darkwake των 22:29 και η κλήση προς
τον πάροχο ξεκίνησε δύο δευτερόλεπτα πριν το μηχάνημα ξανακοιμηθεί.

Τα δύο ρολόγια χώρισαν:

- Το `OPENROUTER_TIMEOUT_MS` (30 δευτ.) **δεν πυροδότησε ποτέ**. Καταγράφηκαν
  latencies `968.622 ms` και `9.724.341 ms` — 16 λεπτά και 2 ώρες 42 λεπτά. Σε
  suspend δεν εκτελείται τίποτα: ούτε ο timer του SDK, ούτε κανένα heartbeat
  που θα μπορούσαμε να γράψουμε.
- Το `updatedAt` στη Mongo, αντίθετα, γερνά κανονικά — ο χρόνος του ύπνου
  μετράει ακέραιος.

Άρα ο reaper ξυπνούσε σε κάθε darkwake, έβλεπε claim δεκαεπτά λεπτών, το
χαρακτήριζε stale και έκανε `attempts++`. Έξι φορές, μέχρι το όριο. Η απόφαση
του μοντέλου ήταν σωστή και έφτασε — `isSupportRequest: false`, `confidence
0.99`, `skippedRule: newsletter` — αλλά τέσσερα δευτερόλεπτα **μετά** το
`FAILED`, οπότε το `markStatus` την απέρριψε δικαιωματικά (το `SKIPPED` είναι
μονότονο από `CLAIMED`, D-κανόνας μετά από δικό του περιστατικό) και έβγαλε
`warn`. Δεύτερη πλήρης κλήση στον πάροχο, χρεωμένη, για μήνυμα ήδη νεκρό.

Το laptop sleep είναι ο πυροδοτητής, όχι η αιτία. Το ίδιο σενάριο το φτιάχνει
κάθε process suspend: `SIGSTOP`, container throttling, VM migration, ένας
πάροχος που όντως αργεί περισσότερο από το κατώφλι.

### Η απόφαση, δύο μέρη

**1. Το σήμα ζωής είναι η ουρά, όχι το ρολόι.** Πριν θερίσει ένα stale claim, ο
reaper ρωτά το BullMQ αν υπάρχει job για αυτό το `zohoMessageId` σε
`active`/`waiting`/`delayed`. Αν υπάρχει, το μήνυμα **δεν** είναι
εγκαταλελειμμένο — αργεί, και ο reaper το προσπερνά χωρίς να αγγίξει τα
`attempts`. Θερίζει μόνο claims **χωρίς job**, που είναι ακριβώς — και μόνο —
το κενό που το D9 τον έβαλε να καλύψει.

Το Redis είναι η σωστή πηγή γιατί επιβιώνει ακριβώς εκεί που το heartbeat
αποτυγχάνει: η κατάσταση του job δεν εξαρτάται από το αν το process μας πρόλαβε
να γράψει κάτι. Δεν προστίθεται πεδίο `lastHeartbeatAt` — θα είχε ακριβώς το
ελάττωμα του `updatedAt`, με ένα index παραπάνω.

Το stalled detection του BullMQ μένει η δικλείδα από κάτω: worker που όντως
πέθανε αφήνει το job να λήξει, το BullMQ το επαναφέρει, και αν εξαντληθούν τα
`TRIAGE_JOB_ATTEMPTS` το job φεύγει από `active` — οπότε ο επόμενος κύκλος του
reaper το βλέπει κανονικά ως ορφανό. Οι δύο μηχανισμοί δεν επικαλύπτονται πια·
στοιβάζονται.

**2. Ο worker σέβεται τον reaper.** Ίδιο μοτίβο με τον processor του D35: πριν
από κάθε **χρεώσιμη ή εξωτερική** κλήση, η pipeline ελέγχει ότι το μήνυμα δεν
το έκλεισε κάποιος άλλος και σταματά με ορατό `warn` όταν το έκλεισε. Το κόστος
είναι μία ανάγνωση ενός πεδίου· το κέρδος είναι ότι κανένα νεκρό μήνυμα δεν
ξαναχρεώνεται στον πάροχο και δεν μετακινεί φακέλους στο Zoho.

Το κριτήριο είναι **«άλλαξε το status από τότε που ξεκίνησε αυτό το πέρασμα»**,
με βάση σύγκρισης την ανάγνωση που κάνει ήδη η `run()` — **όχι** «δεν είναι
`CLAIMED`». Η διαφορά δεν είναι στιλιστική, και το T95 τη βρήκε μετρώντας: η
επανάληψη του BullMQ ξεκινά από `NEEDS_REVIEW`, αφού την έγραψε η προηγούμενη
αποτυχία, οπότε ένας έλεγχος «!== `CLAIMED`» θα μετέτρεπε **κάθε retry σε
σιωπηλό no-op** και θα άφηνε μόνιμη κάθε παροδική αστοχία — ακριβώς το
`retry-determinism.spec.ts` γίνεται κόκκινο. Το rerun του χειριστή (D33) περνά
από `NEEDS_REVIEW → CLAIMED` πριν το enqueue, οπότε το δικό του πέρασμα βλέπει
σταθερό `CLAIMED` και δεν εγκαταλείπεται.

Το πλεονέκτημα του «άλλαξε» είναι ότι δεν κωδικοποιεί λίστα τερματικών status:
ό,τι κι αν προστεθεί αργότερα, η αλλαγή είναι αλλαγή.

Ο reaper κρατά την τελευταία λέξη, όπως στο D35. Η διαφορά με το replay είναι
ότι εκεί ο βρόχος είναι πάνω σε N μηνύματα και ο έλεγχος μπαίνει ανά επανάληψη·
εδώ ο βρόχος είναι τα stages ενός μηνύματος, και ο έλεγχος μπαίνει στα σημεία
που κοστίζουν — όχι σε κάθε stage.

### Το τίμημα

**Ο reaper γίνεται πιο διστακτικός.** Ένα μήνυμα που κόλλησε ενώ το job του
μένει `active` για πάντα δεν θερίζεται ποτέ από εδώ — περιμένει το stalled
detection του BullMQ. Αυτό είναι σωστή σειρά ευθυνών: ο reaper δεν έχει
δουλειά να μαντεύει τι κάνει ένας ζωντανός worker, και το BullMQ ξέρει την
απάντηση.

**Εξάρτηση του reaper από το Redis σε μονοπάτι που πριν ήταν καθαρά Mongo.** Αν
το Redis δεν απαντά, ο reaper δεν μπορεί να αποφασίσει. Δεν θερίζει στα τυφλά:
προσπερνά τον κύκλο με `error` και ξαναδοκιμάζει σε πέντε λεπτά — ένα claim που
έμεινε ορφανό θα είναι εξίσου ορφανό στον επόμενο κύκλο, ενώ ένα `attempts++`
βασισμένο σε άγνωστη κατάσταση δεν παίρνεται πίσω.

**Το `OPENROUTER_TIMEOUT_MS` παραμένει ανενεργό σε suspend** και δεν
προσποιούμαστε ότι το λύνουμε. Καμία υλοποίηση timeout δεν τρέχει σε παγωμένο
process. Αυτό που αλλάζει είναι ότι η αργοπορία δεν παράγει πια ούτε
`attempts++` ούτε δεύτερη χρέωση — μένει μια αργή κλήση που κάποια στιγμή
απαντά ή σκάει.

**Ένα `FAILED` από τον reaper παραμένει αδιάκριτο στο UI** από κάθε άλλο
`FAILED`, όπως και στο D35, και η αιτία μένει στο `lastError`. Καμία αλλαγή στο
wire contract.

### Γνωστό όριο: το ξανα-enqueue είναι no-op όταν το job υπάρχει ως `completed`/`failed`

Μετρήθηκε κατά την επαλήθευση του T94, δεν διορθώνεται εδώ, και **δεν είναι
εισαγωγή του D36** — προϋπήρχε. Το κάνει όμως πιο ορατό, γιατί μετά το T94 η
μόνη διαδρομή προς το `reapOne` είναι ακριβώς αυτές οι καταστάσεις.

Το `addStandardJob` του BullMQ ελέγχει `EXISTS jobIdKey` και, αν το κλειδί
υπάρχει, μεταπηδά σε `handleDuplicatedJob` **ανεξαρτήτως state**. Το κλειδί
επιζεί της ολοκλήρωσης: το triage κρατά ολοκληρωμένα jobs 24 ώρες
(`removeOnComplete: { age: 86_400 }`) και αποτυχημένα **για πάντα**
(`removeOnFail: false`, σκόπιμα — «τίποτα δεν χάνεται σιωπηλά»). Πείραμα σε
απομονωμένο prefix: μετά την ολοκλήρωση, δεύτερο `add` με το ίδιο `jobId`
αφήνει `waiting: 0` και `state: completed` — το job **δεν** ξαναμπήκε.

Συνέπεια: ένα μήνυμα που έμεινε `CLAIMED` ενώ το job του τερμάτισε (ρεαλιστικό
σενάριο: η Mongo έπεσε, οπότε ούτε το `markNeedsReview` της pipeline πρόλαβε να
γράψει) παίρνει `attempts++` κάθε πέντε λεπτά με `queue.add` που δεν κάνει
τίποτα, και μετά από πέντε κύκλους γίνεται `FAILED`. Το τελικό status είναι
εύλογο· η **διαδρομή** λέει ψέματα — το log αναφέρει «ξανα-μπήκαν στην ουρά»
για είκοσι πέντε λεπτά χωρίς καμία επανάληψη να έχει συμβεί, και ο σκοπός του
reaper (να ξαναδοκιμάσει) δεν εκπληρώνεται ποτέ.

Δεν το διορθώνουμε αυτόματα επειδή η προφανής λύση — `queue.remove(jobId)` πριν
το `add` — συγκρούεται μετωπικά με το `removeOnFail: false`: θα έσβηνε ακριβώς
το αποτυχημένο job που κρατάμε επίτηδες ως ίχνος. Η επιλογή ανάμεσα σε «κράτα
το ίχνος, μη δοκιμάσεις ξανά» και «δοκίμασε ξανά, χάσε το ίχνος» (ή σε τρίτο
σχήμα `jobId` ανά προσπάθεια, που σπάει το dedup του D9) είναι δική της
απόφαση και θέλει το δικό της task.

Στο μεταξύ η κατάσταση είναι **ορατή**: το `unknown` — το γνήσιο κενό του D9,
όπου το `add` δουλεύει κανονικά — είναι η μόνη περίπτωση που ο reaper όντως
ξαναβάζει κάτι στην ουρά.

## D37 — Ο λόγος της απόφασης γράφεται στη Mongo: `decisionReason` + `decisionDetail`

Ο τύπος `Decision` κουβαλά από το T15 δύο πεδία διάγνωσης: `reason` (closed
enum — `SkipReason` ή `NeedsReviewReason`) και προαιρετικό `detail` (κωδικός
για ανθρώπινη ανάγνωση: όνομα header, pattern ρύθμισης, `schema_miss …`).
**Κανένα από τα δύο δεν έφτανε ποτέ στο `processed_messages`.** Το finalize
γράφει `decision` μόνο για `CREATE_TICKET` και `skippedRuleKey` μόνο για τα
SKIP που ταίριαξε το μοντέλο· ο λόγος έμενε αποκλειστικά στη γραμμή log της
στιγμής της επεξεργασίας.

### Το περιστατικό (2026-08-06)

Ερώτηση χειριστή για ένα συγκεκριμένο μήνυμα
(`1786032181893141701`, newsletter της Creality): «με ποιον κανόνα έγινε
skipped;». Η εγγραφή έλεγε `status: SKIPPED`, `decisionPath: RULE`,
`decision: null`, `skippedRuleKey: null` — δηλαδή «κάποιος ντετερμινιστικός
κανόνας», χωρίς να λέει ποιος από τους τέσσερις.

Η απάντηση βγήκε με **λογική εξάλειψη πάνω στις σημερινές ρυθμίσεις**:
`blockedDomains` κενό, ο αποστολέας δεν ταιριάζει σε κανένα `dropSenders`
pattern, το thread match θα είχε δώσει άλλο `decisionPath` — άρα μένει ο
κανόνας #1. Η μέθοδος δουλεύει μόνο κατά τύχη: οι ρυθμίσεις είναι μεταβλητές
(D17) και μια αλλαγή στο `dropSenders` κάνει το ίδιο ερώτημα αναπάντητο για
όλο το ιστορικό. Και ακόμη κι όταν δουλεύει, δεν λέει **ποιο** header έκοψε
το μήνυμα — `Precedence: bulk` ή `List-Id` είναι διαφορετική πληροφορία για
όποιον ρυθμίζει κανόνες.

Η αρχή «το γιατί αυτό το email πήγε εκεί απαντιέται από τη Mongo, όχι από τα
logs» είναι ήδη γραμμένη — στο D28, για το `skippedRuleKey`. Απλώς δεν είχε
επεκταθεί στον ίδιο τον λόγο.

### Η απόφαση

Δύο νέα πεδία στο `processed_messages`, γραμμένα από το `finalize` για κάθε
`SKIP` και κάθε `NEEDS_REVIEW`, με ρητό `null` σε `CREATE_TICKET` /
`APPEND_TO_TICKET` (ίδια σύμβαση με `decision` και `skippedRuleKey`: μια
επανάληψη δεν κληρονομεί τον λόγο προηγούμενης απόπειρας):

- `decisionReason` — ο κωδικός του closed enum. **Μετρήσιμος και
  φιλτραρίσιμος**: πάνω του πατά το φίλτρο του Triage Explorer.
- `decisionDetail` — ο κωδικός διάγνωσης, ή `null`.

**Δύο πεδία και όχι ένα**, για τον λόγο που ο `Decision` τα κρατά χωριστά από
την αρχή: το ένα είναι κλειδί ομαδοποίησης, το άλλο ελεύθερη διάγνωση. Ενωμένα
σε ένα string, κάθε μέτρηση θα απαιτούσε parsing και το `AUTO_SUBMITTED`
θα έσπαγε σε τρεις διαφορετικές τιμές (`auto-submitted · precedence`,
`… · list-id`, `… · x-autoreply`).

**Ποτέ περιεχόμενο email.** Η εγγύηση δεν είναι νέα — υπάρχει ήδη στην πηγή
κάθε `detail` (`parseClassification`: «μόνο κωδικούς και ονόματα πεδίων, ποτέ
τιμές από την απάντηση»· οι κανόνες γράφουν όνομα header ή pattern ρύθμισης).
Αυτό που αλλάζει είναι ότι τώρα το `detail` **επιβιώνει και ταξιδεύει στο
wire**, οπότε η εγγύηση χρειάζεται δικό της test αντί για σχόλιο.

**Κανένα backfill.** Τα υπάρχοντα documents δεν αποκτούν πεδίο και διαβάζονται
ως `null` → «άγνωστος λόγος» στο UI. Η πληροφορία δεν υπάρχει πουθενά για να
ανακτηθεί: τα logs δεν κρατιούνται και το `classification_audit` καλύπτει μόνο
όσα πέρασαν από το μοντέλο. Ένα ψευδο-backfill με ξανα-εκτέλεση των κανόνων
πάνω στις **σημερινές** ρυθμίσεις θα έγραφε λόγο που δεν ίσχυσε ποτέ — ακριβώς
το λάθος που η απόφαση διορθώνει.
