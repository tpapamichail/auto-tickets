# ADR — αρχιτεκτονικό αποτύπωμα του έργου

Συμπυκνωμένη εικόνα του συστήματος σε έξι ενότητες: τι κάνει, με τι, πώς είναι
δομημένο, ποιοι κανόνες δεσμεύουν κάθε αλλαγή, τι τιμήματα δεχτήκαμε και γιατί.

**Δεν αντικαθιστά** τα `DECISIONS.md` και `ARCHITECTURE.md` — τα συνοψίζει. Η
αναλυτική αιτιολόγηση κάθε απόφασης μένει στο `DECISIONS.md` (D1–D20), το πλήρες
δέντρο αρχείων και τα service interfaces στο `ARCHITECTURE.md`.

## Συγχρονισμός με το knowledge graph

Το ίδιο κείμενο είναι αποθηκευμένο στο `codebase-memory-mcp` ώστε να φορτώνεται
αυτόματα σε κάθε session:

```
manage_adr(project='Users-thomaspapamichail-projects-auto-sales', mode='get')
```

**Αυτό το αρχείο είναι η πηγή αλήθειας.** Ο συγχρονισμός δεν είναι αυτόματος —
μετά από κάθε αλλαγή εδώ, ξαναγράψε το γράφημα με `mode='update'` περνώντας το
περιεχόμενο από το `## PURPOSE` και κάτω.

> **Παγίδα:** το `manage_adr(mode='update')` επιστρέφει `{"status":"updated"}`
> **και όταν δεν έχει γράψει τίποτα**. Επαλήθευσε πάντα με `mode='get'` αμέσως
> μετά. Εγγραφή ~11 KB με πίνακες και backticks απέτυχε σιωπηλά· η ίδια ουσία σε
> απλό markdown πέρασε. Γι' αυτό οι ενότητες παρακάτω αποφεύγουν πίνακες και
> έντονη γραφή.

---

## PURPOSE

Αυτόματη διαλογή (triage) εισερχόμενων email του Zoho Mail σε tickets του Zoho Desk.
Ο poller σαρώνει τον φάκελο εισερχομένων, ένας deterministic rule engine απορρίπτει
τον θόρυβο (auto-replies, bulk, blocked domains) και ταιριάζει συνέχειες συζητήσεων,
και ό,τι απομένει ταξινομείται από LLM (μέσω OpenRouter) σε δομημένο schema. Η
απόφαση καταλήγει σε δημιουργία ticket, σχόλιο σε υπάρχον ticket, απόρριψη ή
ανθρώπινο review — και το email μετακινείται στον αντίστοιχο φάκελο.

Θεμελιώδης κανόνας του domain: τίποτα δεν πάει στα σκουπίδια σιωπηλά. Κάθε
αμφιβολία, σφάλμα ή timeout καταλήγει σε NEEDS_REVIEW, ποτέ σε σιωπηλή απόρριψη.

Το πλάνο ζει στο plan/ — DECISIONS.md (D1-D20, κλειδωμένες αποφάσεις),
ARCHITECTURE.md, και αυτοτελή task files plan/tasks/T##-*.md.

## STACK

- Runtime: Node 22.17.1, pnpm 10.16.0, TypeScript 5.7 με strict: true (D11)
- Framework: NestJS 11 (common, core, config, mongoose, schedule, terminus)
- Persistence: MongoDB μέσω Mongoose 9 — πηγή αλήθειας, όχι ο φάκελος email
- Queue: BullMQ 5 πάνω σε Redis (ioredis)· τοπικά στο localhost:6380 (D12)
- LLM: OpenRouter μέσω του openai SDK με custom baseURL (D10)
- Validation: zod 4 — env schema, settings schema, LLM output schema
- Observability: nestjs-pino / pino, prom-client (/metrics), terminus
- Tests: jest + ts-jest (unit, src/**/*.spec.ts), supertest (e2e,
  test/**/*.e2e-spec.ts), nock για HTTP mocking, mongodb-memory-server,
  node --test για τα helpers του scripts/

## ARCHITECTURE

Modular NestJS monolith, ~154 αρχεία TS. Layers όπως προκύπτουν από το γράφημα:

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

Pipeline (7 stages, src/processing/stages/):
fetchContent, normalize, redact, ruleEngine, [llmClassifier], decide, act, finalize

- act.stage.ts είναι το μοναδικό σημείο ελέγχου του shadowMode. Κανένα
  if (shadowMode) δεν επιτρέπεται μέσα στους Zoho clients.
- finalize γράφει πρώτα στο Mongo· η μετακίνηση του email γίνεται τελευταία
  και η αποτυχία της δεν αλλάζει το status.

Ροή ingestion: ο poller κάνει client-side watermark paging (το messages/view
δέχεται μόνο start/limit, όχι φίλτρο receivedTime — D8), με overlap 10 λεπτών και
όριο ασφαλείας POLL_MAX_PAGES. Κάθε μήνυμα claim-άρεται με insertOne(CLAIMED) πριν
το enqueue· ο claim reaper ξανα-ενθέτει claims παλαιότερα των
CLAIM_REAPER_STALE_MINUTES (D9).

Ρυθμίσεις: Mongo, μετά env, μετά default (D17). Οι λειτουργικές ρυθμίσεις (μοντέλο,
κατώφλια, folder/org/department IDs, blocked domains, shadow mode) ζουν στη Mongo
και διαβάζονται μόνο από τον SettingsService. Οι bootstrap ρυθμίσεις (runtime,
υποδομή, κρυπτογραφία, secrets, region base URLs, HTTP timeouts,
QUEUE_CONCURRENCY) μένουν στο .env και διαβάζονται μόνο από τον AppConfigService.
Κριτήριο διαχωρισμού: αν η τιμή χρειάζεται για να σηκωθεί η εφαρμογή, όχι αν
είναι ευαίσθητη. Το settings.schema.ts είναι η μοναδική πηγή αλήθειας: από αυτό
παράγονται validation, defaults, mapping προς ονόματα env, και metadata φόρμας.

Zoho auth (D2): ένας Self Client, δύο ανεξάρτητα refresh tokens (MAIL, DESK), το
καθένα από δικό του Generate Code. Ο ZohoAuthService κρατά ανά service cache,
mutex και προληπτικό refresh στα 55 λεπτά. Τα refresh tokens μένουν σε env (δεν
λήγουν, δεν κάνουν rotation)· στη Mongo πάνε μόνο τα access tokens,
κρυπτογραφημένα με AES-256-GCM (common/crypto/token-cipher.ts).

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
  (src/processing/thread-key.ts).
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
- priority ευθυγραμμισμένο με το picklist του Desk (D13) — Normal, Medium, High,
  χωρίς μεταφραστικό στρώμα. Το Low και το Urgent της αρχικής προδιαγραφής θα
  απορρίπτονταν από το Desk.
- Κάθε μήνυμα καταλήγει σε φάκελο (D16) — TICKETED στο /Ticketed, SKIPPED στο
  /Skipped, NEEDS_REVIEW στο /Review. Το status στη Mongo και ο φάκελος στο Zoho
  λένε το ίδιο πράγμα με το ίδιο όνομα.
- Το app δεν δημιουργεί ποτέ φακέλους (D15) — μόνο επικυρώνει. Τους δημιουργεί
  idempotent το scripts/zoho-discover.mjs --create-folders.
- Validation στο PUT, όχι στο boot (D18/D19) — οι έλεγχοι τρέχουν μόνο όταν το
  υποψήφιο snapshot έχει όλα όσα χρειάζονται, πάνω στις προτεινόμενες τιμές
  συγχωνευμένες με τις τρέχουσες. Μπλοκάρει μόνο το βέβαιο όχι (missing,
  unsupported, δηλαδή 422)· το unreachable γράφεται με warn.
- Ποτέ settingsSchema.partial() (D19) — το .partial() του zod v4 εφαρμόζει τα
  .default() και στα απόντα κλειδιά, σβήνοντας σιωπηλά ό,τι έδινε το .env. Η
  επικύρωση γίνεται ανά κλειδί, μόνο για όσα στάλθηκαν.
- Ποτέ περιεχόμενο email στα logs — μόνο IDs, decisions, μετρικές. Κάθε log line
  φέρει zohoMessageId ως correlation id. Το redactor.ts καθαρίζει passwords, IBAN,
  κάρτες, ΑΦΜ πριν φύγει οτιδήποτε προς το LLM.
- Καμία δικτυακή κλήση στα unit tests — Zoho Mail/Desk, OpenRouter, Mongo, Redis
  πάντα mocked. Ονόματα tests περιγράφουν συμπεριφορά, όχι υλοποίηση.
- Κανένα ID hardcoded — org, department, folders, base URLs πάντα από
  env/settings (D1, D14).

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
- Χτίζουμε στο demo Desk org (D14). Το production org 660405058 (Pointer)
  επιστρέφει 403 με το τρέχον token· η υλοποίηση γίνεται στο 919565358. Η μετάβαση
  θέλει νέο refresh token και diff των δύο discovery snapshots.

## PHILOSOPHY

- Ποτέ σιωπηλή απόρριψη. Σε κάθε αμφιβολία για συμπεριφορά: NEEDS_REVIEW. Ένα
  false negative (χαμένο αίτημα πελάτη) είναι ασύγκριτα χειρότερο από ένα false
  positive (ένα ticket παραπάνω για ανθρώπινο μάτι).
- Deterministic πρώτα, LLM μετά. Ό,τι μπορεί να κριθεί από headers και λίστες
  κρίνεται εκεί — φθηνά, αναπαραγώγιμα, χωρίς κόστος tokens.
- Κάθε απόφαση αναπαραγώγιμη. Το classification_audit κρατά prompt version,
  settingsVersion, usage tokens και το πλήρες output — ώστε να εξηγείται πάντα
  γιατί ένα email κατέληξε εκεί που κατέληξε.
- Οι αποφάσεις γράφονται, δεν επαναλαμβάνονται. Το plan/DECISIONS.md είναι η
  μοναδική πηγή· τα task files παραπέμπουν εκεί. Κάθε απόφαση φέρει το γιατί και
  το τίμημά της.
- Ένα κόκκινο test είναι δουλειά, όχι εμπόδιο. Ποτέ skip, ποτέ comment out, ποτέ
  προσαρμογή του test για να περάσει ο κώδικας. Ένα task τελειώνει με πράσινα
  tests, όχι με «γράφτηκε ο κώδικας».
- Η γλώσσα του έργου είναι τα ελληνικά — commits, docs, task files, ονόματα tests.
  Οι τεχνικοί όροι και τα identifiers μένουν στην αρχική τους μορφή.
