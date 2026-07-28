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
