# ADR — αρχιτεκτονικό αποτύπωμα του έργου

Συμπυκνωμένη εικόνα του συστήματος σε έξι ενότητες: τι κάνει, με τι, πώς είναι
δομημένο, ποιοι κανόνες δεσμεύουν κάθε αλλαγή, τι τιμήματα δεχτήκαμε και γιατί.

**Δεν αντικαθιστά** τα `DECISIONS.md` και `ARCHITECTURE.md` — τα συνοψίζει. Η
αναλυτική αιτιολόγηση κάθε απόφασης μένει στο `DECISIONS.md` (D1–D32), το πλήρες
δέντρο αρχείων και τα service interfaces στο `ARCHITECTURE.md`.

## Συγχρονισμός με το knowledge graph

Το ίδιο κείμενο είναι αποθηκευμένο στο `codebase-memory-mcp` ώστε να φορτώνεται
αυτόματα σε κάθε session:

```
manage_adr(project='Users-thomaspapamichail-projects-auto-tickets', mode='get')
```

**Αυτό το αρχείο είναι η πηγή αλήθειας.** Ο συγχρονισμός δεν είναι αυτόματος —
μετά από κάθε αλλαγή εδώ, ξαναγράψε το γράφημα με `mode='update'` περνώντας το
περιεχόμενο από το `## PURPOSE` και κάτω.

> **Παγίδα:** το `manage_adr(mode='update')` επιστρέφει `{"status":"updated"}`
> **και όταν δεν έχει γράψει τίποτα**. Επαλήθευσε πάντα με `mode='get'` αμέσως
> μετά. Εγγραφή ~11 KB με πίνακες και backticks απέτυχε σιωπηλά· η ίδια ουσία σε
> απλό markdown πέρασε. Γι' αυτό οι ενότητες παρακάτω αποφεύγουν πίνακες και
> έντονη γραφή.
>
> **Παρατήρηση 2026-07-30 (T60):** στην αρχή του task το `mode='get'`
> απαντούσε `{"content":"","status":"no_adr"}` — το γράφημα ήταν **κενό**,
> παρότι προηγούμενο task είχε δει `"updated"`. Η επανεγγραφή ολόκληρου του
> κειμένου (~27 KB, μηδέν πίνακες, μηδέν backticks) πέρασε και επαληθεύτηκε με
> `mode='get'`. Άρα το μέγεθος **δεν** είναι το κριτήριο· η μορφή είναι. Καμία
> εγγραφή δεν θεωρείται περασμένη χωρίς σύγκριση περιεχομένου.
>
> **Παρατήρηση 2026-07-30 (D26):** το γράφημα βρέθηκε **ξανά κενό**
> (`no_adr`), παρότι το T60 είχε επαληθεύσει εγγραφή. Η επανεγγραφή ολόκληρου
> του κειμένου στο `auto-tickets` πέρασε και επαληθεύτηκε με `mode='get'`.
> Συμπέρασμα: το γράφημα **δεν** είναι μόνιμη αποθήκη — η επανεγγραφή είναι
> μέρος της ρουτίνας, όχι εξαίρεση.
>
> **Παρατήρηση 2026-07-31 (D29):** ξανά `no_adr` στην αρχή του task, παρότι το
> D26 είχε επαληθεύσει εγγραφή στο `auto-tickets`. Τρίτη φορά — άρα το
> `mode='get'` **πριν** την επεξεργασία δεν είναι έλεγχος ρουτίνας αλλά μέρος
> της διαδικασίας: αν απαντήσει κενό, γράφεται ολόκληρο το κείμενο από το
> `## PURPOSE` και κάτω, όχι μόνο το delta.
>
> **Παρατήρηση 2026-07-31 (D30):** `no_adr` **ξανά**, τέταρτη συνεχόμενη φορά
> μέσα σε δύο μέρες. Δεν είναι πλέον παρατήρηση αλλά η **κανονική** κατάσταση:
> υπέθεσε ότι το γράφημα είναι κενό και γράψε ολόκληρο το κείμενο, χωρίς να
> σχεδιάσεις delta που δεν θα έχει πάνω σε τι να πατήσει.

---

## PURPOSE

Αυτόματη διαλογή (triage) εισερχόμενων email του Zoho Mail σε tickets του Zoho Desk.
Ο poller σαρώνει τον φάκελο εισερχομένων, ένας deterministic rule engine απορρίπτει
τον θόρυβο (auto-replies, bulk, blocked domains) και ταιριάζει συνέχειες συζητήσεων,
και ό,τι απομένει ταξινομείται από LLM (μέσω OpenRouter) σε δομημένο schema. Η
απόφαση καταλήγει σε δημιουργία ticket, σχόλιο σε υπάρχον ticket, απόρριψη ή
ανθρώπινο review — και το email σημαίνεται ανάλογα, με μετακίνηση ή ετικέτα.

Θεμελιώδης κανόνας του domain: τίποτα δεν πάει στα σκουπίδια σιωπηλά. Κάθε
αμφιβολία, σφάλμα ή timeout καταλήγει σε NEEDS_REVIEW, ποτέ σε σιωπηλή απόρριψη.

Ο χειριστής βλέπει το σύστημα μέσα από ένα τοπικό UI (Nuxt SPA): ρυθμίζει το
pipeline, βλέπει τι αποφασίστηκε, και εξηγεί γιατί ένα email κατέληξε εκεί που
κατέληξε — χωρίς πρόσβαση στο filesystem και χωρίς restart.

Το πλάνο ζει στο plan/ — DECISIONS.md (D1-D32, κλειδωμένες αποφάσεις),
ARCHITECTURE.md, και αυτοτελή task files plan/tasks/T##-*.md.

## STACK

- Δομή: pnpm monorepo (D21) — apps/api, apps/web, packages/shared. Εντολές από
  τη ρίζα με delegation --filter. Το .env ζει στο apps/api, όχι στη ρίζα.
- Runtime: Node 22.17.1, pnpm 10.16.0, TypeScript 5.7 με strict: true (D11)
- Framework (api): NestJS 11 (common, core, config, mongoose, schedule, terminus)
- Framework (web): Nuxt 4 με ssr: false, Nuxt UI v4, Pinia (D22)
- Persistence: MongoDB μέσω Mongoose 9 — πηγή αλήθειας, όχι ο φάκελος email
- Queue: BullMQ 5 πάνω σε Redis (ioredis)· τοπικά στο localhost:6380 (D12)
- LLM: OpenRouter μέσω του openai SDK με custom baseURL (D10)
- Validation: zod 4 — env schema, settings schema, LLM output schema
- Observability: nestjs-pino / pino, prom-client (/metrics), terminus
- Tests api: jest + ts-jest (unit, apps/api/src/**/*.spec.ts), supertest (e2e,
  apps/api/test/**/*.e2e-spec.ts), nock για HTTP mocking, mongodb-memory-server
- Tests web: vitest + @vue/test-utils σε happy-dom, με stubbed $fetch — καμία
  κλήση προς το api. Ξεχωριστή εντολή: pnpm test:web
- Tests scripts: node --test για τα helpers του scripts/

## ARCHITECTURE

Δύο apps και ένα shared package (D21). Το apps/api είναι modular NestJS
monolith, ~100 αρχεία TS χωρίς τα specs. Layers όπως προκύπτουν από το γράφημα:

- entry: ingestion/ (poller, watermark store, claim reaper), processing/
  (BullMQ worker + pipeline)
- core (υψηλό fan-in): persistence/, classification/, common/
- περιφέρεια: zoho/ (HTTP clients), admin/, health/, metrics/, config/

Σύνορα κλήσεων: processing προς classification (11), processing προς persistence
(7), zoho προς persistence (6), ingestion προς classification (6).

Αρχή διαχωρισμού ευθυνών:
- processing/ ορχηστρώνει — δεν ξέρει λεπτομέρειες Zoho.
- zoho/* clients είναι χαζοί HTTP wrappers — καμία business logic.
- classification/ είναι pure — normalized input σε decision, κανένα I/O προς Zoho.

Pipeline (7 stages, apps/api/src/processing/stages/):
fetchContent, normalize, redact, ruleEngine, [llmClassifier], decide, act, finalize

- act.stage.ts είναι το μοναδικό σημείο ελέγχου του shadowMode. Κανένα
  if (shadowMode) δεν επιτρέπεται μέσα στους Zoho clients. Εκεί ζει και ο
  δεύτερος guard, του deskWritesEnabled (D29).
- finalize γράφει πρώτα στο Mongo· η σήμανση του email (disposeOf) γίνεται
  τελευταία και η αποτυχία της δεν αλλάζει το status.

Ροή ingestion: ο poller κάνει client-side watermark paging (το messages/view
δέχεται μόνο start/limit, όχι φίλτρο receivedTime — D8), με overlap 10 λεπτών και
όριο ασφαλείας POLL_MAX_PAGES. Κάθε μήνυμα claim-άρεται με insertOne(CLAIMED) πριν
το enqueue· ο claim reaper ξανα-ενθέτει claims παλαιότερα των
CLAIM_REAPER_STALE_MINUTES (D9).

Ρυθμίσεις: Mongo, μετά env, μετά default (D17). Οι λειτουργικές ρυθμίσεις (μοντέλο,
κατώφλια, folder/label/org/department IDs, disposition ανά έκβαση, blocked domains,
shadow mode, εγγραφές στο Desk) ζουν στη Mongo
και διαβάζονται μόνο από τον SettingsService. Οι bootstrap ρυθμίσεις (runtime,
υποδομή, κρυπτογραφία, secrets, region base URLs, HTTP timeouts,
QUEUE_CONCURRENCY) μένουν στο .env και διαβάζονται μόνο από τον AppConfigService.
Κριτήριο διαχωρισμού: αν η τιμή χρειάζεται για να σηκωθεί η εφαρμογή, όχι αν
είναι ευαίσθητη. Το settings.schema.ts είναι η μοναδική πηγή αλήθειας: από αυτό
παράγονται validation, defaults, mapping προς ονόματα env, metadata φόρμας — και,
μέσω του GET /admin/settings/schema, ολόκληρη η φόρμα του UI.

Zoho auth (D2): ένας Self Client, δύο ανεξάρτητα refresh tokens (MAIL, DESK), το
καθένα από δικό του Generate Code. Ο ZohoAuthService κρατά ανά service cache,
mutex και προληπτικό refresh στα 55 λεπτά. Τα refresh tokens μένουν σε env (δεν
λήγουν, δεν κάνουν rotation)· στη Mongo πάνε μόνο τα access tokens,
κρυπτογραφημένα με AES-256-GCM (apps/api/src/common/crypto/token-cipher.ts).
Scopes Mail: accounts.READ, folders.READ, folders.CREATE, messages.READ,
messages.UPDATE, tags.READ (το τελευταίο για τη λίστα ετικετών, D24).

UI (apps/web, D22): Nuxt 4 SPA στη θύρα 3001, πέντε περιοχές — dashboard (/),
triage (λίστα /triage και λεπτομέρεια /triage/:id), ρυθμίσεις (/settings),
ιστορικό ρυθμίσεων (/history) και replay lab (/replay και /replay/:id, D34).
Κατάσταση σε Pinia stores με polling· καμία δική του βάση, κανένα δικό του
authentication. Ο browser μιλά μόνο στο /api/** του ίδιου origin: ένας catch-all
Nitro route (server/api/[...path].ts) προωθεί το αίτημα στο api και εγχέει το
Authorization: Bearer από server-side runtimeConfig. Το ADMIN_BEARER_TOKEN δεν
φτάνει ποτέ στον browser και ο BearerGuard του api μένει ως έχει.

Read-model του UI (D23): GET /admin/messages (φίλτρα status, decisionPath, q,
from, to, σελιδοποίηση server-side), GET /admin/messages/:zohoMessageId (με το
classification_audit του μηνύματος) και GET /admin/stats?hours=N, πάνω στα
processed_messages και classification_audit. Καμία κλήση προς Zoho ανά προβολή —
μόνο τα discovery endpoints, on-demand μέσα από τη φόρμα ρυθμίσεων. Το
read-model μένει read-only· οι ενέργειες πάνω σε μήνυμα ζουν σε ξεχωριστά
POST endpoints (D33, παρακάτω).

Ενέργειες χειριστή (D33): POST /admin/messages/:zohoMessageId/actions/dismiss,
.../approve και .../rerun, μόνο πάνω σε μήνυμα με status NEEDS_REVIEW — η
μετάβαση status είναι το conditional update που κλειδώνει την ενέργεια, 404
ή 409 όταν δεν γίνεται δεκτή. Ζουν σε ξεχωριστό apps/api/src/admin/actions/,
το μόνο /admin/* που γράφει στη Mongo και στο Zoho, ενώ ο MessagesController
των read-model endpoints μένει read-only. Το approve κάνει μία ζωντανή
ανάγνωση Mail τη στιγμή της ενέργειας, η δεύτερη εξαίρεση του D23 μετά το
discovery. Ο κοινός εφαρμοστής έκβασης disposition-applier
(apps/api/src/processing/disposition-applier.ts) βγήκε από το act stage και
τον καλούν τώρα και οι δύο νέοι executors.

Replay lab (D34): offline backtest πάνω στο αποθηκευμένο sentPrompt (D30) του
classification_audit, σε πλήρη απομόνωση από την παραγωγή. Το
apps/api/src/replay/ δεν κάνει import κανέναν Zoho client — δομικά, όχι με
flag. Το ReplayModule εισάγει το ClassificationModule μόνο για τον
OpenRouterClient· ο LlmClassifierService δεν εισάγεται πουθενά εκεί, γιατί
εκείνος γράφει classification_audit. Δικός του CircuitBreaker instance
(σταθερές στον κώδικα, όχι ρύθμιση) και δική του BullMQ ουρά replay
(concurrency 1) στο ίδιο Redis, ώστε το triage queue να μην περιμένει ποτέ
πίσω από πείραμα. Τα αποτελέσματα ζουν σε δύο νέες collections χωρίς TTL:
replay_runs (φίλτρα corpus, candidate config επιλυμένο, κατάσταση, μετρητές,
ευρετήριο createdAt φθίνον) και replay_results (μία γραμμή ανά μήνυμα: παλιά
απόφαση, νέα απόφαση, diff, usage tokens· strict throw ώστε καμία προσπάθεια
να γράψει sentPrompt ή άλλο άγνωστο πεδίο να μην περάσει σιωπηλά· ευρετήριο
runId συν changed). Το admin API — POST /admin/replay/preview, POST
/admin/replay, GET /admin/replay, GET /admin/replay/:id, GET
/admin/replay/:id/results — ζει στο ReplayController: το preview δεν γράφει
τίποτα, ο έλεγχος structured_outputs (D10) του candidate μοντέλου τρέχει
μόνο στο create, και μόνο ένα run ενεργό τη φορά (409 στο δεύτερο). Το UI
προσθέτει την περιοχή /replay: φόρμα πειράματος με προεπισκόπηση κόστους,
λίστα runs με polling όσο υπάρχει ενεργό run, και πίνακας diff με link στη
λεπτομέρεια triage κάθε μηνύματος.

Ο reaper των κολλημένων run (D35): apps/api/src/replay/replay-reaper.service.ts,
δίπλα στον replay executor, με δικό του @Cron κάθε πέντε λεπτά — άλλο domain
και άλλη collection από τον claim reaper του ingestion (D9), ίδιο μοτίβο. Κλείνει
σε FAILED κάθε run RUNNING ή PENDING που δεν έδειξε πρόοδο πάνω από ένα κατώφλι
σταθερό στον κώδικα (δεκαπέντε λεπτά για RUNNING, δέκα για PENDING), με την
αιτία γραμμένη στο error του run. Η πρόοδος είναι το updatedAt, που ήδη
προχωράει με κάθε μετρητή που ενημερώνει ο processor ανά μήνυμα — κανένα νέο
πεδίο heartbeat. Ο processor ελέγχει την κατάσταση του run πριν από κάθε
κλήση στο μοντέλο και σταματά μόλις δεν είναι πια RUNNING, ώστε ένα run που
έκλεισε ο reaper να μην ξαναγραφτεί από τον worker του που ζούσε ακόμη.

Discovery endpoints (η μοναδική εξαίρεση του D23): mail/accounts,
mail/folders?accountId, mail/labels?accountId, desk/organizations,
desk/departments?orgId, desk/priorities?orgId (D31 — DeskPriorityOption {value},
από το organizationFields?module=tickets) και llm/models. Κάθε control της
φόρμας δένει στο control.type του schema, ποτέ στο κλειδί της ρύθμισης· όταν
μια λίστα δεν έρθει ή έρθει κενή, το πεδίο πέφτει σε ελεύθερο κείμενο με ορατή
εξήγηση αντί να κλειδώσει (D19).

packages/shared: οι τύποι του wire contract και τα enums (statuses, decision
paths, categories, DepartmentMapping, PriorityMapping, Disposition, DTOs των
admin endpoints), workspace
dependency και των δύο apps. Αλλαγή συμβολαίου σπάει compile, όχι runtime. Το
apps/web κάνει alias στην πηγή (packages/shared/src) επειδή το dist είναι
CommonJS για χάρη του Nest.

## PATTERNS

- TDD υποχρεωτικό για κάθε αλλαγή συμπεριφοράς: Red, Green, Refactor. Το test
  γράφεται πρώτο και πρέπει να το δεις κόκκινο για τον σωστό λόγο. Bug fix ίσον
  regression test πρώτα. Εξαιρούνται μόνο μηχανικές αλλαγές (renames, config, docs).
- Το κεντρικό session είναι ενορχηστρωτής, όχι υλοποιητής — η δουλειά εκτελείται
  σε subagents, ένα ανά αυτοτελές task file, με ρητή επιλογή model/effort ανά task.
- Git flow — κάθε δουλειά σε feature/{ID}-{slug} από develop. Ποτέ commit σε
  develop/master χωρίς ρητή εντολή, ποτέ auto-merge.
- Rule engine καθαρά αρνητικός (D5) — μόνο απορρίπτει και ταιριάζει threads.
  Κανένα ticket δεν δημιουργείται χωρίς κρίση LLM. Σειρά κανόνων: auto-submitted
  headers, drop senders, thread match, blocked domains, μετά LLM.
- Thread key από RFC 5322 headers, όχι από το Zoho (D5) — κανένα endpoint του Mail
  δεν επιστρέφει threadId. Το κλειδί παράγεται στο fetch-content stage: το πρώτο
  References, μετά In-Reply-To, μετά Message-ID, μετά το messageId ως fallback
  (apps/api/src/processing/thread-key.ts).
- Ένα immutable settings snapshot ανά job (D17) — η TriagePipeline παίρνει ένα
  snapshot στην αρχή και το περνά στο PipelineContext. Τα stages ποτέ δεν διαβάζουν
  από τον SettingsService απευθείας, αλλιώς ένα μήνυμα θα μπορούσε να περάσει το
  llm με το παλιό threshold και το act με το νέο.
- Το category είναι tag, όχι πεδίο του Desk (D4) — δικό μας taxonomy 8 τιμών
  (hosting, domains, email, ssl, website, billing, technical, other). Αλλαγή
  taxonomy ίσον ένα enum και οι περιγραφές στο prompt, καμία παραμετροποίηση Desk.
- Το τμήμα το επιλέγει το μοντέλο, από ρύθμιση (D20) — η λίστα
  zohoDeskDepartments αντιστοιχεί key σε Zoho department id. Το μοντέλο βλέπει
  μόνο τα key και τις περιγραφές τους, ποτέ τα ids. Κενή λίστα σημαίνει «όπως
  πριν»: όλα στο προεπιλεγμένο τμήμα (D3). Κάτω από το
  llmDepartmentConfidenceThreshold δεν δημιουργείται ticket — NEEDS_REVIEW.
- Κανόνες τακτοποίησης των SKIPPED είναι δεδομένα, όχι κώδικας (D28, ίδιο
  μοτίβο με το D20) — λίστα zohoMailSkippedRules {key, label, description,
  disposition, folderId?, labelId?, markAsRead}, ταίριασμα σημασιολογικό από
  το LLM μέσα στην ίδια κλήση ταξινόμησης (skippedRule, skippedRuleConfidence,
  PROMPT_VERSION v3). Η έκβαση του κανόνα υπερισχύει της γενικής
  zohoMailSkippedDisposition μόνο για SKIP· κενή λίστα σημαίνει «όπως πριν».
- Τρία σκαλιά λειτουργίας από δύο boolean, όχι enum (D29) — shadowMode true
  σημαίνει παρατήρηση (τίποτα προς τα έξω), shadowMode false με
  deskWritesEnabled false σημαίνει διαλογή μόνο στο Mail (ετικέτες, φάκελοι
  και κανόνες κανονικά, κανένα ticket), και shadowMode false με
  deskWritesEnabled true σημαίνει πλήρης λειτουργία. Ο δεύτερος guard
  μπαίνει μετά το resolveDepartmentId, ώστε η
  αντιστοίχιση τμημάτων να επικυρώνεται στη δοκιμή. Το executed false
  παραμένει συνώνυμο του shadow mode· το ίχνος το κρατά πεδίο
  deskWritesEnabled του processed_messages, αλλιώς ένα TICKETED χωρίς ticket
  id είναι αδιάκριτο από αποτυχία του Desk.
- priority ευθυγραμμισμένο με το picklist του Desk (D13) — Normal, Medium, High,
  χωρίς μεταφραστικό στρώμα. Το Low και το Urgent της αρχικής προδιαγραφής θα
  απορρίπτονταν από το Desk. Από το D31 αυτό είναι η **προεπιλογή**, όχι ο
  μόνος τρόπος: ισχύει ακριβώς όσο η λίστα zohoDeskPriorities είναι κενή.
- Η προτεραιότητα είναι δεδομένα ρύθμισης (D31, τρίτη φορά το μοτίβο του D20 και
  του D28) — λίστα zohoDeskPriorities {key, label, description, zohoPriority}.
  Το picklist priority παραμετροποιείται ανά οργανισμό, άρα δεν είναι σταθερά
  του κώδικα. Το μοντέλο βλέπει μόνο τα key με τις περιγραφές τους· η
  μετάφραση key σε zohoPriority γίνεται στο act (resolvePriority). Κενή λίστα
  σημαίνει «όπως πριν» (D13 αυτούσιο). key εκτός λίστας δίνει
  PriorityMismatchError και NEEDS_REVIEW, ποτέ σιωπηλή πτώση σε προεπιλογή. Το
  zohoPriority επικυρώνεται ζωντανά στο PUT (PRIORITY_NOT_IN_ORG, 422) —
  σε αντίθεση με τους στόχους του D28, γιατί λάθος τιμή δεν χαλάει σήμανση
  αλλά απορρίπτει κάθε createTicket. Άγνωστο picklist (κενή απάντηση,
  unreachable) γράφει warn και το PUT περνά (D19).
- Κάθε μήνυμα σημαίνεται με disposition ανά έκβαση (D16, αναθεωρημένο από D24) —
  move (φάκελος, προεπιλογή), label (ετικέτα, το μήνυμα μένει), ή both.
  Προεπιλογή move σε TICKETED στο /Ticketed, SKIPPED στο /Skipped, NEEDS_REVIEW
  στο /Review — το status στη Mongo και ο φάκελος στο Zoho λένε το ίδιο πράγμα
  με το ίδιο όνομα. Ο φάκελος-προορισμού δεν είναι πια στατικά υποχρεωτικός· η
  απαίτηση είναι σημασιολογική, ανά disposition (readiness gate + PUT validation,
  όχι τύπος του compiler).
- Σε both η ετικέτα μπαίνει πριν τη μετακίνηση (D24) — αν το μήνυμα φύγει πρώτα
  και μετά αποτύχει η ετικέτα, έχει ήδη φύγει από τα μάτια του ανθρώπου με
  ελλιπή σήμανση. Το markAsRead τρέχει μόνο μετά από επιτυχή μετακίνηση: μήνυμα
  που μένει στο inbox και σημαίνεται διαβασμένο χάνει την ορατότητα για την
  οποία δεν μετακινήθηκε.
- Το app δεν δημιουργεί ποτέ φάκελο ή ετικέτα (D15, D24) — μόνο επικυρώνει. Τους
  φακέλους τους δημιουργεί idempotent το scripts/zoho-discover.mjs
  --create-folders· δεν υπάρχει αντίστοιχο --create-labels.
- Validation στο PUT, όχι στο boot (D18/D19) — οι έλεγχοι τρέχουν μόνο όταν το
  υποψήφιο snapshot έχει όλα όσα χρειάζονται, πάνω στις προτεινόμενες τιμές
  συγχωνευμένες με τις τρέχουσες. Μπλοκάρει μόνο το βέβαιο όχι (missing,
  unsupported, δηλαδή 422)· το unreachable γράφεται με warn.
- Ποτέ settingsSchema.partial() (D19) — το .partial() του zod v4 εφαρμόζει τα
  .default() και στα απόντα κλειδιά, σβήνοντας σιωπηλά ό,τι έδινε το .env. Η
  επικύρωση γίνεται ανά κλειδί, μόνο για όσα στάλθηκαν.
- Η φόρμα ρυθμίσεων παράγεται από το schema, δεν γράφεται στο χέρι — ολόκληρη
  χτίζεται από το GET /admin/settings/schema. Καμία ρύθμιση δεν αναφέρεται με το
  όνομά της στο apps/web· ό,τι μπαίνει στο SETTINGS_DEFINITION του api
  εμφανίζεται στο UI μόνο του. Το ίδιο control τροφοδοτεί και το ιστορικό, ώστε
  φόρμα και ιστορικό να λένε το ίδιο πράγμα με τα ίδια λόγια.
- Ποτέ περιεχόμενο email στα logs — μόνο IDs, decisions, μετρικές. Κάθε log line
  φέρει zohoMessageId ως correlation id.
- Το redaction είναι security boundary, σε τέσσερις στρώσεις με δεσμευτική σειρά
  (D25): μυστικά χωρίς λέξη-κλειδί (private keys, provider tokens, JWT,
  connection strings, wp-config, .my.cnf), κωδικοί με λέξη-κλειδί δίπλα (με
  διαχωριστικό, ή με κλειστή λίστα συνδετικών: μου είναι, είναι, μου, is),
  εντροπία (>=20 χαρακτήρες, >3.5 bits/char, με allowlist που εξαιρεί UUID, git
  SHA, message-id, domain/URL, δομημένο κώδικα ή μονοπάτι, και κάθε token με
  ελληνικό γράμμα, αγνοώντας την περιβάλλουσα στίξη), και ελληνικά
  αναγνωριστικά με checksum (IBAN mod-97, Luhn, ΑΦΜ, ΑΜΚΑ, ταυτότητα με
  ομόγραφα). Η σειρά κωδικοποιείται στο PRIORITY του resolveOverlaps και ορίζει
  ποιο span επιβιώνει σε επικάλυψη. Fail-closed: το RedactionResult είναι
  discriminated union και σε blocked το text είναι σταθερά null — PRIVATE_KEY,
  MULTIPLE_SECRETS (3 διακριτά password/secret — η εντροπία λογοκρίνει αλλά δεν
  μπλοκάρει μόνη της), STRUCTURED_DUMP, MOSTLY_SENSITIVE, SCAN_ERROR.
  Το blocked σημαίνει NEEDS_REVIEW/CONTENT_BLOCKED_SENSITIVE χωρίς καμία κλήση
  στο LLM, ούτε για το θέμα· το bodyText συνεχίζει να πάει πλήρες στο Desk.
  Καμία τιμή δεν επιστρέφεται στα hits (μόνο τύπος, θέση, μήκος) και δεν
  υπάρχει vault ή rehydrate. Τα κατώφλια μένουν σταθερές στον κώδικα, όχι
  ρυθμίσεις: ένα blockRedactionRatio από UI ακυρώνει σιωπηλά το module. Κάθε
  αλλαγή στα αρχεία common/text/* θέλει review.
- Κανένα security control δεν παίρνει την παράμετρό του από το κείμενο που
  ελέγχει (D26). Ο redactor είχε placeholder guard: υπολόγιζε από το input τα
  διαστήματα που έμοιαζαν ήδη λογοκριμένα ([SECRET_1], [IBAN_1]) και εξαιρούσε
  κάθε span που τα ακουμπούσε. Επειδή το input το γράφει ο αποστολέας, ένα
  πληκτρολογημένο [SECRET_1] απενεργοποιούσε τη λογοκρισία και —μέσω των
  post-guard spans— τα PRIVATE_KEY, MULTIPLE_SECRETS, MOSTLY_SENSITIVE. Ο guard
  καταργήθηκε ολόκληρος. Η redact καλείται μία φορά ανά κείμενο στην παραγωγή
  (μόνο στο NormalizeStage, για σώμα και θέμα), άρα το idempotency ήταν
  ιδιότητα μόνο των tests και δεν άξιζε την επιφάνεια επίθεσης. Ένα δεύτερο
  πέρασμα αφήνει πλέον το κείμενο σταθερό αλλά παράγει hits — το μηδέν hits δεν
  ήταν ποτέ ιδιότητα ασφαλείας, το καμία τιμή δεν επανεμφανίζεται είναι. Το
  δέντρο fail-closed κοιτά όπου μπορεί το raw κείμενο, όχι ό,τι επέζησε από
  ενδιάμεσα φίλτρα.
- Το audit κρατά αυτούσιο ό,τι έφυγε στο LLM (D30) — το πεδίο sentPrompt του
  classification_audit είναι το user message όπως στάλθηκε, με τον αποστολέα,
  το λογοκριμένο θέμα, το λογοκριμένο σώμα και τους οριοθέτες με τον nonce,
  γραμμένο από το ίδιο string που πήρε ο client και ποτέ από δεύτερο χτίσιμο
  του prompt. Γεμάτο και όταν η κλήση απέτυχε, γιατί το κείμενο είχε ήδη φύγει·
  κενό μόνο όταν δεν χτίστηκε ποτέ (breaker ανοιχτός, ή εγγραφή πριν το T72).
  Το system μέρος δεν αποθηκεύεται: χτίζεται μόνο από ρυθμίσεις και
  ταυτοποιείται από τα promptVersion και settingsVersion της ίδιας εγγραφής.
- Η θερμοκρασία του μοντέλου είναι 0 by default, ρύθμιση όχι σταθερά (D27) — έξι
  emails πανομοιότυπα πήραν αντιφατικές αποφάσεις με το default 1.0 του API. Το
  strict: true του structured output εγγυάται τη μορφή, όχι το περιεχόμενο· η
  αναπαραγωγιμότητα της ταξινόμησης περνά από το OPENROUTER_TEMPERATURE.
- Το confidence είναι βεβαιότητα για την απάντηση, όχι πιθανότητα να είναι ticket
  (D32) — το μοντέλο διάβαζε τη διφορούμενη γραμμή του prompt ανάποδα και έδινε
  confidence 0.1 σε newsletter που είχε αναγνωρίσει με βεβαιότητα, ρίχνοντάς το
  σε NEEDS_REVIEW πριν καν εξεταστεί το skippedRule. Το prompt λέει πλέον ρητά
  ότι σιγουριά πως ΔΕΝ είναι αίτημα σημαίνει υψηλό confidence. Ο κώδικας
  απόφασης δεν άλλαξε — το κατώφλι έκανε ακριβώς τη δουλειά του. PROMPT_VERSION
  v4 σε v5: άλλαξε η σημασία πεδίου του συμβολαίου, όχι μόνο η διατύπωση.
- Καμία δικτυακή κλήση στα unit tests — Zoho Mail/Desk, OpenRouter, Mongo, Redis
  πάντα mocked. Ονόματα tests περιγράφουν συμπεριφορά, όχι υλοποίηση.
- Τα σχήματα του Zoho επαληθεύονται ζωντανά πριν γραφτεί fixture (D15, D24) — η
  τεκμηρίωση έχει αποδειχθεί λάθος σε έξι σημεία, και τα λάθη επιβίωσαν σε
  πράσινα tests επειδή τα fixtures ήταν γραμμένα από αυτήν. Το πιο διδακτικό:
  το όνομα ετικέτας είναι displayName, όχι labelName — ένας mapper γραμμένος
  για το δεύτερο δεν σκάει, πέφτει σε fallback και δείχνει 19ψήφια ids ως
  ονόματα σε λίστα επιλογής.
- Κανένα ID hardcoded — org, department, folders, labels, base URLs πάντα από
  env/settings (D1, D14).
- Η μετάβαση status είναι το κλείδωμα (D33) — κάθε ενέργεια χειριστή (approve,
  dismiss, rerun) εκτελείται μέσα από conditional update στο
  processed_messages που αλλάζει status μόνο αν είναι ακόμη NEEDS_REVIEW.
  Δεύτερο αίτημα, διπλό κλικ, δύο καρτέλες ή retry βρίσκει το status αλλαγμένο
  και παίρνει 409, χωρίς να εκτελέσει τίποτα δεύτερη φορά· δεν χρειάζεται
  κατανεμημένο lock, η Mongo δίνει την ατομικότητα.
- decisionPath OPERATOR (D33) — κάθε απόφαση που προκύπτει από approve ή
  dismiss γράφεται με αυτό το μονοπάτι, ώστε ένα ticket που ενέκρινε άνθρωπος
  να μην είναι αδιάκριτο από ticket που έκρινε το μοντέλο. Το rerun δεν το
  γράφει, γιατί δεν αποφασίζει τίποτα το ίδιο — ζητά απλώς νέο πέρασμα.
- forceFreshClassification (D33) — το rerun περνά αυτό το flag στο payload
  του job της ουράς· το llm stage το σέβεται και προσπερνά το replay store
  μόνο γι' αυτό το πέρασμα. Χωρίς αυτό θα επέστρεφε την παλιά απόφαση από το
  classification_audit και θα έμοιαζε με κουμπί που δουλεύει χωρίς να κάνει
  τίποτα· το audit μένει append-only, η νέα κρίση γράφεται δίπλα στην παλιά.
- Το replay είναι classification-only πάνω στο αποθηκευμένο sentPrompt (D34)
  — χτίζει το system prompt από το candidate snapshot (τρέχουσες ρυθμίσεις
  συγχωνευμένες με τα overrides του πειράματος) και στέλνει ως user message
  το αποθηκευμένο sentPrompt αυτούσιο· ξανατρέχει το decide ως pure
  συνάρτηση πάνω στα candidate κατώφλια. Δεν ξανατρέχει fetch, normalize ή
  redact — το raw σώμα δεν αποθηκεύεται πουθενά και δεν αποθηκεύεται για
  χάρη του replay. Τρέχει πάντα τον τρέχοντα κώδικα prompt (το PROMPT_VERSION
  του build που τρέχει το replay), ποτέ παλιό — η σύγκριση είναι πάντα «τι
  αποφασίστηκε τότε» έναντι «τι θα αποφάσιζε το τώρα», ποτέ τότε έναντι τότε.
  Κανένα πείραμα δεν αγγίζει το replay store της παραγωγής προς καμία
  κατεύθυνση: ο executor δεν διαβάζει το findLatestClassification (θα
  συνέκρινε το χθες με το χθες) και δεν γράφει στο classification_audit (θα
  δηλητηρίαζε το store της παραγωγής με αποφάσεις πειράματος).
- Η κατάσταση ενός run έχει προθεσμία (D35) — το heartbeat δεν είναι νέο
  πεδίο αλλά το updatedAt που ήδη προχωράει με κάθε μετρητή που ενημερώνει ο
  processor ανά μήνυμα. Ο reaper έχει την τελευταία λέξη: κλείνει σε FAILED
  κάθε run RUNNING ή PENDING χωρίς πρόοδο πάνω από το κατώφλι του, με
  conditional update πάνω σε status και ώρα μαζί, οπότε δεν μπορεί να πατήσει
  πάνω σε ζωντανή μετάβαση ούτε σε run που ξύπνησε στο ενδιάμεσο. Ο processor
  σέβεται αυτή την απόφαση: σταματά μέσα στον βρόχο, πριν από κάθε κλήση στο
  μοντέλο, μόλις δει ότι το run που εκτελεί δεν είναι πια δικό του — ώστε ένα
  run που έκλεισε ο reaper να μην ξαναγραφτεί σιωπηλά από τον worker του που
  ζούσε ακόμη.
- Ο λόγος της απόφασης είναι δεδομένο της Mongo, όχι log (D37) — το
  processed_messages κρατά decisionReason (closed enum) και decisionDetail
  (κωδικός διάγνωσης, ποτέ περιεχόμενο email) για κάθε SKIP και NEEDS_REVIEW,
  φιλτραρίσιμο από το GET /admin/messages και ορατό στο Triage Explorer.
  Χωρίς backfill: τα ιστορικά μηνύματα διαβάζονται ως null.

## TRADEOFFS

- Το LLM είναι single point of failure για κάθε ticket (D5). Τίμημα του καθαρά
  αρνητικού rule engine. Καλύπτεται από circuit breaker προς NEEDS_REVIEW.
- Ένα επιπλέον API call ανά email για τα headers (D7). Το messages/view και το
  /content δεν επιστρέφουν Auto-Submitted, Precedence, X-Autoreply· χρειάζεται
  δεύτερη κλήση GET originalmessage. Αξίζει — είναι ο μόνος deterministic τρόπος
  να μη γεμίσει το Desk με out-of-office.
- Structured output δεν είναι εγγυημένο μέσω OpenRouter (D10). Μοντέλα που δεν
  υποστηρίζουν json_schema strict το αγνοούν σιωπηλά· το zod το πιάνει και βγάζει
  NEEDS_REVIEW, αλλά θα το ανακαλύψεις όταν όλα πάνε σε review. Άμυνα: έλεγχος στο
  GET /api/v1/models ότι το μοντέλο έχει structured_outputs.
- Χάνεται το αυτόματο prompt caching (D10). Μέσω OpenRouter θέλει ρητό
  cache_control και μόνο σε μοντέλα που το υποστηρίζουν — flag, default off.
- Το system prompt δεν είναι πια module-level σταθερά (D20). Χτίζεται ανά κλήση
  από τη λίστα τμημάτων, οπότε το caching prefix αλλάζει όταν αλλάξει η λίστα —
  δηλαδή όταν το αποφασίσει άνθρωπος, όχι ανά email. Η εγγύηση απομόνωσης μένει:
  η λίστα είναι έμπιστη ρύθμιση σε ξεχωριστή παράμετρο από τα δεδομένα email.
- Η προτεραιότητα παύει να είναι σταθερά που ελέγχει ο compiler (D31) και γίνεται
  τιμή που πληκτρολογεί ο χειριστής. Ένα τυπογραφικό στο zohoPriority φράζει τη
  δημιουργία κάθε ticket — γι' αυτό μπαίνει ζωντανό validation στο PUT και
  επιλογή από λίστα στη φόρμα. Καλύπτει όμως μόνο τη στιγμή της αποθήκευσης: αν
  αλλάξει το picklist από το Desk μετά, το app το μαθαίνει στην πρώτη αποτυχία.
  Και το caching prefix του prompt αποκτά τρίτη πηγή μεταβολής (D20, D28, D31) —
  πάντα με ανθρώπινη ενέργεια, ποτέ ανά email. Παρελκόμενο: το
  ClassificationResult.priority γίνεται string, όπως το department του D20 —
  ένα cast που κρύβει τη διαφορά είναι χειρότερο από πλατύτερο τύπο.
- Χάνεται το fail-fast στο boot (D18). Η εφαρμογή σηκώνεται αρύθμιστη
  (UNCONFIGURED) αντί να κρασάρει, αλλιώς θα υπήρχε deadlock: δεν θα σηκωνόταν για
  να σερβίρει το UI που θα διόρθωνε τη ρύθμιση που την εμποδίζει να σηκωθεί. Ένα
  λάθος deployment στέκεται σιωπηλά. Αντίμετρο: /health/ready γυρίζει 503 με ρητή
  αιτία, και η κατάσταση εκτίθεται ως metric.
- Διάδοση ρυθμίσεων με TTL cache 30 δευτερολέπτων, χωρίς pub/sub (D17). Ο poller
  τρέχει κάθε 90 δευτερόλεπτα, οπότε η καθυστέρηση είναι μικρότερη από έναν κύκλο·
  το κόστος ενός subscriber connection με τα tests του δεν δικαιολογείται.
- Τα secrets μένουν στο .env (D17). Τεχνικά μπορούν να πάνε στη Mongo, αλλά σέρνουν
  authentication για το UI, write-only πεδία και key rotation — καθένα δική του
  απόφαση. Συνέπεια: η σύνδεση με Zoho από UI δεν γίνεται ακόμη.
- QUEUE_CONCURRENCY μένει bootstrap (D17). Ο worker του BullMQ το παίρνει στην
  κατασκευή· runtime αλλαγή θα απαιτούσε restart με ενεργά jobs στη μέση.
- zohoThreadId κενό μέχρι το finalize (D5). Ο poller κάνει claim πριν κατέβουν τα
  headers. Το fallback στο messageId κρατά κάθε μήνυμα χωρίς headers σε δικό του
  νήμα — το χειρότερο είναι νέο ticket αντί για append, ποτέ συγχώνευση άσχετων
  συζητήσεων.
- Το web δεν έχει authentication (D22). Αν εκτεθεί εκτός localhost, όλα είναι
  ανοιχτά σε όποιον βλέπει τη θύρα — μαζί με το admin API πίσω από τον proxy.
  Ρητός περιορισμός: dev server και τεκμηρίωση δένουν σε localhost. Το
  production build **δεν** το κάνει μόνο του: ο Nitro ακούει σε 0.0.0.0 εκτός
  αν του δοθεί `HOST=127.0.0.1`.
- Το UI ήταν read-only (D23) μέχρι να αποκτήσει τη φάση ενεργειών που η ίδια η
  D23 προέβλεπε (D33): approve, dismiss και rerun πάνω σε NEEDS_REVIEW, με
  idempotency από το conditional update της μετάβασης status και συνέπεια με
  τους φακέλους μέσω του ίδιου disposition-applier (D16/D24). Ό,τι έμεινε
  read-only είναι το read-model καθαυτό (λίστα, λεπτομέρεια, στατιστικά) και
  κάθε status εκτός NEEDS_REVIEW — ένα TICKETED ή SKIPPED δεν έχει ενέργεια
  πάνω του ακόμη.
- Το UI αποκτά ενέργειες σε ένα web χωρίς authentication (D22, D33). Όσο όλα
  δένουν σε localhost η επιφάνεια δεν αλλάζει ουσιαστικά — το PUT
  /admin/settings άλλαζε ήδη τη συμπεριφορά όλων των μηνυμάτων, τώρα
  προστίθενται ενέργειες σε ένα-ένα. Η έκθεση εκτός localhost γίνεται ακόμη
  πιο ανεπίτρεπτη.
- Το approve αντιγράφει τη σειρά εκτέλεσης του act/finalize σε δεύτερο σημείο
  του κώδικα (D33). Όχι τη λογική — resolvers και clients ξαναχρησιμοποιούνται
  — αλλά την ορχήστρωση: μια μελλοντική αλλαγή στη σειρά, π.χ. πότε γράφεται
  το decisionPath, πρέπει να γίνει και στα δύο μονοπάτια.
- Το UI δεν δείχνει το σώμα του email (D23). Δεν αποθηκεύεται πουθενά· το
  κοντινότερο είναι το sentPrompt του audit (D30), και για τις εγγραφές πριν
  από αυτό το redactedInput. Για το πλήρες κείμενο ο χειριστής ανοίγει το Zoho
  Mail με το zohoMessageId που του δίνει το UI.
- Το λογοκριμένο σώμα αποθηκεύεται δύο φορές στο ίδιο document (D30). Το
  redactedInput μένει ως έχει δίπλα στο sentPrompt — μια append-only collection
  χωρίς TTL δεν καθαρίζεται με migration. Η αύξηση αφορά μόνο το τι φαίνεται,
  όχι το τι στέλνεται· ό,τι ξεφύγει από το redaction κάθεται πλέον σε δύο πεδία
  αντί για ένα, και δεν υπάρχει ούτε αναζήτηση ούτε εξαγωγή ούτε διαγραφή.
- Το ιστορικό δείχνει folder και label IDs ωμά, όχι ονόματα (D23). Η μετάφραση
  θα απαιτούσε ζωντανή κλήση στο Zoho ανά προβολή σελίδας. Οι τιμές choice
  μεταφράζονται κανονικά — τα ελληνικά τους είναι τοπικά, μέσα στο schema.
- Το monorepo κόστισε μία μετακίνηση που άγγιξε κάθε path (D21) — tsconfig,
  jest, nest-cli, docs, εντολές. Έγινε με git mv σε αποκλειστικό task, χωρίς
  καμία αλλαγή συμπεριφοράς.
- Χτίζουμε στο demo Desk org (D14). Το production org 660405058 (Pointer)
  επιστρέφει 403 με το τρέχον token· η υλοποίηση γίνεται στο 919565358. Η μετάβαση
  θέλει νέο refresh token και diff των δύο discovery snapshots.
- Σε disposition label το inbox δεν αδειάζει ποτέ (D24). Ο poller ξαναβλέπει το
  ίδιο μήνυμα σε κάθε κύκλο και το απορρίπτει στο claim (idempotent, καμία διπλή
  επεξεργασία) — αλλά «πόσο γεμάτο είναι το inbox» παύει να είναι δείκτης υγείας.
  Σχεδιασμός, όχι διαρροή: η εναλλακτική (μετακίνηση) ήταν το ίδιο το πρόβλημα
  που το D24 λύνει.
- Η ανάγνωση της λίστας ετικετών χρειαζόταν scope που έλειπε από το token
  (D24) — GET /api/accounts/{id}/labels απαντούσε 401 INVALID_OAUTHSCOPE, το
  discovery endpoint το μετέφραζε σε 502. Λύθηκε 2026-07-30: το token πήρε
  το scope ZohoMail.tags.READ, ζωντανά επιβεβαιωμένο πάνω στον λογαριασμό
  thomas@pointer.gr. Το σχήμα της απάντησης είχε επίσης λάθος στην τεκμηρίωση
  (το όνομα είναι displayName, όχι labelName) — διορθώθηκε.
- Οι κανόνες τακτοποίησης SKIPPED δεν προσθέτουν ντετερμινιστικούς matchers
  (D28) — ό,τι εκφράζεται ντετερμινιστικά καλύπτεται ήδη από
  dropSenders/blockedDomains, δεύτερη μηχανή θα ήταν δεύτερη πηγή αλήθειας.
  Κάτω από το κατώφλι ταιριάσματος ισχύει η προεπιλεγμένη έκβαση, όχι
  ανθρώπινος έλεγχος· και το readiness δεν επικυρώνει τους στόχους
  (folder/label) των κανόνων ζωντανά — λάθος id γίνεται ορατό μόνο ως warning
  στο act stage, όχι κλειστό gate.
- Η κατάσταση λειτουργίας διαβάζεται από δύο boolean μαζί, όχι από έναν τύπο
  (D29). Ο πίνακας των τριών σκαλιών ζει στην τεκμηρίωση αντί στον compiler,
  και η δοκιμαστική λειτουργία αφήνει δύο κενά: το APPEND_TO_TICKET μένει
  αδοκίμαστο (χωρίς ticket δεν γράφεται thread_ticket_map) και η επιλογή
  τμήματος δεν αποτυπώνεται σε ετικέτα.
- Το redaction πληρώνεται σε false positives και σε παραδεδεγμένα κενά (D25).
  Τρία false positives τα βρήκαν τα fixtures του T60 και διορθώθηκαν στο T61: το
  σκέτο PHP stack trace που κατέληγε MULTIPLE_SECRETS, η λέξη κώδικα που
  σβηνόταν ως κωδικός, και το allowlist εντροπίας που το ακύρωνε μια παρένθεση.
  Το τίμημα της πρώτης διόρθωσης είναι νέο κενό: ένα base64 μυστικό που περιέχει
  / περνά τη στρώση εντροπίας. Δεκαέξι κενά συνολικά είναι γραμμένα ρητά για
  τον φάκελο συμμόρφωσης — το redactedInput του audit είναι μόνιμο χωρίς TTL,
  ονόματα και domains πελατών δεν αφαιρούνται, τα συνημμένα δεν σαρώνονται
  καθόλου, ένας κωδικός σε τρέχοντα λόγο χωρίς λέξη-κλειδί και κάτω από το
  κατώφλι εντροπίας περνά, και κάθε token με ελληνικό γράμμα εξαιρείται από τη
  στρώση εντροπίας. Το acceptance είναι fixtures αληθινών emails
  (redactor.fixtures.spec.ts), όχι tests που επιβεβαιώνουν τα δικά μας regex.
- Το sentPrompt ξαναφεύγει προς τρίτο πάροχο στο replay lab (D34),
  ενδεχομένως άλλο μοντέλο ή upstream απ' αυτό που το είδε αρχικά. Το threat
  model του D25 δεν αποκτά νέο asset — ό,τι φεύγει έχει ήδη φύγει και κάθεται
  μόνιμα στο audit — αλλά ο κύκλος παρόχων που το βλέπουν μπορεί να πλατύνει
  με ένα κλικ χειριστή. Αποδεκτό: το replay υπάρχει ακριβώς για να δοκιμάζονται
  άλλα μοντέλα, αλλά είναι κανάλι εξόδου λογοκριμένου περιεχομένου ισοδύναμο
  με το ζωντανό pipeline. Δεύτερο τίμημα: οι συγκρίσεις across PROMPT_VERSION
  δεν είναι ελεγχόμενο πείραμα — ανάμεσα στο τότε και το τώρα μπορεί να
  άλλαξαν και ρυθμίσεις και κώδικας μαζί· το run καταγράφει promptVersion και
  settingsVersion και των δύο πλευρών ώστε η ανάγνωση να ξέρει τι συγκρίνει,
  αλλά δεν μπορεί να απομονώσει τη μεταβλητή. Τρίτο: μία ακόμη ουρά, ένας
  worker και δύο collections — μόνιμη επιφάνεια υποδομής για λειτουργία που
  τρέχει σπάνια. Γνωστό όριο λειτουργίας, αναθεωρημένο από το D35: ένα run
  που κόπηκε σε σκληρό τερματισμό μένει RUNNING μέχρι το επόμενο πέρασμα του
  reaper, όχι για πάντα, και μπλοκάρει κάθε επόμενο πείραμα με 409 μόνο για
  όσο διαρκεί αυτό το παράθυρο αναμονής — άμεση συνέπεια του «κανένα
  resume/cancel στη v1», όχι πια αδιέξοδο που θέλει χειριστή στη Mongo.
- Ο reaper πληρώνεται σε false positive (D35): ένα ζωντανό run που αργεί
  περισσότερο από το κατώφλι σκοτώνεται ενώ ακόμη δούλευε. Αντίμετρο: το
  κατώφλι είναι πολλαπλάσιο (περίπου δεκαπλάσιο) του χειρότερου ρεαλιστικού
  διαστήματος χωρίς πρόοδο ανά μήνυμα — άθροισμα των προσπαθειών retry του
  OpenRouter client, όχι διάρκεια ολόκληρου του run — και ο έλεγχος του
  processor περιορίζει τη ζημιά σε πρόωρο τερματισμό, ποτέ σε αλλοιωμένα
  αποτελέσματα. Δεύτερο τίμημα, το ίδιο που άφησε ανοιχτό το D34: ο χειριστής
  εξακολουθεί να μην έχει άμεσο τρόπο ξεμπλοκαρίσματος πριν περάσει το
  κατώφλι ανίχνευσης — μόνο να περιμένει ή να παρέμβει χειροκίνητα στη Mongo
  ως δεύτερη επιλογή. Το κατώφλι μένει σταθερά στον κώδικα, όχι ρύθμιση: δεν
  είναι όριο κόστους, είναι παράμετρος χωρίς λόγο να αλλάζει από φόρμα.

## PHILOSOPHY

- Ποτέ σιωπηλή απόρριψη. Σε κάθε αμφιβολία για συμπεριφορά: NEEDS_REVIEW. Ένα
  false negative (χαμένο αίτημα πελάτη) είναι ασύγκριτα χειρότερο από ένα false
  positive (ένα ticket παραπάνω για ανθρώπινο μάτι).
- Deterministic πρώτα, LLM μετά. Ό,τι μπορεί να κριθεί από headers και λίστες
  κρίνεται εκεί — φθηνά, αναπαραγώγιμα, χωρίς κόστος tokens.
- Κάθε απόφαση αναπαραγώγιμη. Το classification_audit κρατά prompt version,
  settingsVersion, usage tokens, το πλήρες output και το κείμενο που όντως
  στάλθηκε (D30) — ώστε να εξηγείται πάντα γιατί ένα email κατέληξε εκεί που
  κατέληξε, και να ελέγχεται τι ακριβώς είδε ο τρίτος πάροχος.
- Οι αποφάσεις γράφονται, δεν επαναλαμβάνονται. Το plan/DECISIONS.md είναι η
  μοναδική πηγή· τα task files παραπέμπουν εκεί. Κάθε απόφαση φέρει το γιατί και
  το τίμημά της.
- Ρώτα το API, μη διάβασε γι' αυτό. Έξι λάθη της τεκμηρίωσης του Zoho βρέθηκαν
  μόνο με ζωντανές κλήσεις, και κανένα δεν έσκασε — άλλαζαν σιωπηλά τη
  συμπεριφορά. Ένα πράσινο test πάνω σε επινοημένο fixture δεν αποδεικνύει
  τίποτα για το API.
- Ένα κόκκινο test είναι δουλειά, όχι εμπόδιο. Ποτέ skip, ποτέ comment out, ποτέ
  προσαρμογή του test για να περάσει ο κώδικας. Ένα task τελειώνει με πράσινα
  tests, όχι με «γράφτηκε ο κώδικας».
- Η γλώσσα του έργου είναι τα ελληνικά — commits, docs, task files, ονόματα tests.
  Οι τεχνικοί όροι και τα identifiers μένουν στην αρχική τους μορφή.
