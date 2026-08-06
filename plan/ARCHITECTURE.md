# Αρχιτεκτονική

## Αρχή σχεδίασης

- `processing/` **ορχηστρώνει** — δεν ξέρει λεπτομέρειες Zoho.
- `zoho/*` clients είναι **χαζοί HTTP wrappers** — καμία business logic.
- `classification/` είναι **pure** — normalized input → decision, κανένα I/O προς Zoho.
- Η πηγή αλήθειας είναι το **Mongo**, όχι ο φάκελος email.
- Το UI είναι **καταναλωτής του admin API** — διαβάζει το read-model της
  Mongo μέσω proxy, ποτέ ζωντανό Zoho (D23). Το read-model μένει **read-only**·
  οι ενέργειες πάνω σε μήνυμα είναι ρητά ξεχωριστά `POST` endpoints
  (`/admin/messages/:id/actions/*`, D33), ποτέ μεταλλαγή πάνω σε `GET`.

## Monorepo (D21 — Φάση 10)

```
auto-tickets/
  pnpm-workspace.yaml
  package.json            # root scripts: delegation με --filter
  docker-compose.yml      # mongo + redis, μένει στη ρίζα
  scripts/                # zoho-discover κ.λπ. — zero-dep, ρίζα
  apps/
    api/                  # το NestJS — το δέντρο src/ παρακάτω
    web/                  # Nuxt 4 + Nuxt UI v4 + Pinia (ssr: false)
      app/
        layouts/          # shell + sidebar πλοήγησης
        pages/            # / (dashboard), /triage, /triage/[id],
                          # /settings, /history, /replay, /replay/[id] (D34)
        stores/           # Pinia: health, settings, discovery,
                          # dashboard, triage, history, replay
        components/       # settings/, dashboard/, triage/ (D33: OperatorActions,
                          # ApproveDialog, OperatorActionsTrace στη λεπτομέρεια),
                          # replay/ (D34: ReplayRunForm, ReplayRunCard, ReplayDiffTable)
      server/
        api/[...path].ts  # Nitro proxy → api, εγχέει το bearer token
  packages/
    shared/               # τύποι του wire contract — καμία runtime λογική
```

Ο browser μιλά **μόνο** στο `/api/**` του Nuxt (ίδιο origin)· ο Nitro
proxy προσθέτει το `ADMIN_BEARER_TOKEN` server-side (D22). Το web δεν
έχει δικό του authentication — τρέχει μόνο σε localhost.

## Δέντρο αρχείων (`apps/api`)

```
src/
  main.ts
  app.module.ts

  config/
    config.module.ts
    env.schema.ts              # zod, validate-on-boot
    app-config.service.ts      # typed getters

  common/
    errors/domain-errors.ts
    crypto/token-cipher.ts     # AES-256-GCM
    text/
      html-to-text.ts
      quote-stripper.ts        # "On … wrote:", -----Original Message-----
      signature-stripper.ts
      normalizer.ts            # ορχηστρώνει τα παραπάνω + trim
      redactor.ts              # passwords, IBAN, cards, ΑΦΜ
      sanitizer.ts             # LLM output → ασφαλές για Desk
    utils/
      domain-match.ts          # subdomain-aware
      backoff.ts               # exponential + jitter

  persistence/
    persistence.module.ts
    schemas/
      processed-message.schema.ts
      thread-ticket-map.schema.ts
      oauth-token.schema.ts
      classification-audit.schema.ts
      replay-run.schema.ts         # D34 — replay_runs
      replay-result.schema.ts      # D34 — replay_results, strict: 'throw'
    repositories/
      processed-message.repository.ts
      thread-ticket-map.repository.ts
      oauth-token.repository.ts
      classification-audit.repository.ts
      replay-run.repository.ts
      replay-result.repository.ts

  zoho/
    zoho.module.ts
    auth/zoho-auth.service.ts
    mail/zoho-mail.client.ts
    mail/dto/
    desk/zoho-desk.client.ts
    desk/dto/

  queue/
    queue.module.ts
    queue.constants.ts

  ingestion/
    ingestion.module.ts
    poller.service.ts
    watermark.store.ts         # Redis: watermark + distributed lock
    claim-reaper.service.ts

  processing/
    processing.module.ts
    triage.processor.ts        # BullMQ worker
    pipeline.types.ts
    stages/
      fetch-content.stage.ts
      normalize.stage.ts
      rule.stage.ts
      llm.stage.ts
      decide.stage.ts
      act.stage.ts             # ← μοναδικό σημείο ελέγχου SHADOW_MODE
      finalize.stage.ts

  classification/
    classification.module.ts
    rules/rule-engine.service.ts
    llm/
      openrouter.client.ts
      classification.schema.ts # zod
      prompt.ts                # PROMPT_VERSION constant
      circuit-breaker.ts
      classifier.service.ts

  admin/
    admin.module.ts
    bearer.guard.ts
    admin.controller.ts
    shadow-report.service.ts
    actions/                     # D33 — το μόνο /admin/* που γράφει προς Zoho
      actions.module.ts
      actions.controller.ts      # POST .../actions/{dismiss,approve,rerun}
      actions.service.ts         # guards λειτουργίας, μετάφραση σε 404/409
      dismiss.executor.ts
      approve.executor.ts        # η δεύτερη ζωντανή ανάγνωση Mail (D23)
      rerun.executor.ts
    replay.controller.ts         # D34 — preview/create/list/detail/results

  replay/                        # D34 — πλήρης απομόνωση από την παραγωγή:
                                  # κανένας Zoho client στα dependencies, καμία
                                  # εγγραφή σε audit/processed/thread-map,
                                  # δικός του circuit breaker, δική του ουρά
    replay.module.ts
    replay.service.ts            # corpus, preview κόστους, δημιουργία run
    replay.processor.ts          # BullMQ worker, ουρά `replay` (concurrency 1)
    replay-executor.token.ts     # interface ReplayExecutor
    replay-executor.service.ts   # OpenRouter → decide, δικός του breaker
    replay-reaper.service.ts     # D35 — @Cron κάθε 5': κλείνει σε FAILED κάθε
                                  # run RUNNING/PENDING χωρίς πρόοδο πάνω από
                                  # το κατώφλι του (updatedAt). Άλλο domain και
                                  # άλλη collection από τον claim reaper του D9
                                  # (ingestion/claim-reaper.service.ts) — δύο
                                  # reapers, ίδιο μοτίβο (@Cron, conditional
                                  # update), καμία κοινή γραμμή κώδικα.

  health/health.module.ts, health.controller.ts
  metrics/metrics.module.ts, metrics.service.ts, metrics.controller.ts
```

## Service interfaces

### `AppConfigService`
Typed getters πάνω από το validated zod object. Καμία πρόσβαση σε
`process.env` εκτός του `env.schema.ts`.

### `ZohoAuthService`
```ts
type ZohoService = 'MAIL' | 'DESK';

getAccessToken(service: ZohoService): Promise<string>  // cache → mongo → refresh
invalidate(service: ZohoService): Promise<void>        // σε 401
```
Ανά service: δικό του refresh token (env), cache, mutex, εγγραφή Mongo.
Προληπτικό refresh στα 55'. Ένα in-flight refresh **ανά service** το πολύ —
ένα refresh του Mail δεν μπλοκάρει το Desk.

### `ZohoMailClient`
```ts
listMessages(p: { folderId: string; start: number; limit: number }): Promise<MailMessageSummary[]>
getContent(messageId: string): Promise<string>          // HTML ή text body
getOriginalMessage(messageId: string): Promise<string>  // raw RFC822 → headers (D7)
moveToFolder(messageId: string, folderId: string): Promise<void>
listFolders(): Promise<MailFolder[]>                    // boot validation
```

### `ZohoDeskClient`
```ts
findContactByEmail(email: string): Promise<DeskContact | null>
createContact(input: CreateContactInput): Promise<DeskContact>
createTicket(input: CreateTicketInput): Promise<DeskTicket>
addComment(ticketId: string, body: string): Promise<void>
listDepartments(orgId?: string): Promise<DeskDepartment[]>      // D20
listTicketPriorities(orgId?: string): Promise<string[]>         // D31
```
Header `orgId` σε κάθε κλήση.

Το `listTicketPriorities` διαβάζει το `organizationFields?module=tickets` και
βγάζει τα `allowedValues[].value` του πεδίου με `apiName` `priority` — το
picklist είναι παραμετροποιήσιμο ανά οργανισμό, όχι σταθερά του Desk. Πεδίο
απόν ή χωρίς `allowedValues` → **κενή λίστα, όχι σφάλμα**: «δεν ξέρω» δεν είναι
«καμία τιμή» (D19).

### `RuleEngineService`
```ts
evaluate(input: NormalizedMessage): Promise<RuleOutcome | null>  // null → πήγαινε στο LLM
```
Pure ως προς Zoho· διαβάζει μόνο το `thread_ticket_map`.

### `LlmClassifierService`
```ts
classify(input: RedactedMessage): Promise<ClassificationResult | ClassifierFailure>
```
Ποτέ δεν πετάει· σε κάθε σφάλμα/timeout/schema-miss επιστρέφει failure που
ο `decide` μεταφράζει σε `NEEDS_REVIEW`.

### `ActStage`
Το **μοναδικό** σημείο που ελέγχει `SHADOW_MODE`. Κανένα `if (shadowMode)`
δεν επιτρέπεται μέσα στους Zoho clients. Εκεί ζει και ο δεύτερος guard, του
`deskWritesEnabled` (D29): κόβει μόνο τις εγγραφές προς το Desk, μετά τον
shadow guard και μετά την αναζήτηση τμήματος.

Εκεί γίνεται και η μετάφραση των δύο λιστών ρύθμισης σε τιμές του Desk —
καθαρή αναζήτηση, καμία κρίση:

- `resolveDepartmentId` — `key` → `zohoDepartmentId` (D20).
- `resolvePriority` — `key` → `zohoPriority` (D31). Κενή ή απούσα λίστα
  σημαίνει «όπως πριν»: η τιμή του μοντέλου πάει **αυτούσια** στο Desk (D13).
  `key` εκτός λίστας → `PriorityMismatchError` → `NEEDS_REVIEW`, ποτέ σιωπηλή
  πτώση σε προεπιλεγμένη προτεραιότητα.

## Ροή pipeline

```
fetchContent → normalize → redact → ruleEngine → [llmClassifier] → decide → act → finalize
```

`finalize` γράφει πάντα στο Mongo **πρώτα**· η μετακίνηση του email γίνεται
τελευταία και η αποτυχία της δεν αλλάζει το status.

## Ρυθμίσεις-δεδομένα και discovery

Τρεις ρυθμίσεις είναι **λίστες δεδομένων**, όχι κώδικας — αλλάζουν χωρίς
deploy, και σε όλες η **κενή λίστα σημαίνει «όπως πριν»**:

| Ρύθμιση | Τι ορίζει | Κενή λίστα |
|---|---|---|
| `zohoDeskDepartments` (D20) | `key` → `zohoDepartmentId` | κανένα πεδίο τμήματος στο LLM· όλα στο προεπιλεγμένο τμήμα |
| `zohoDeskPriorities` (D31) | `key` → `zohoPriority` | `Normal \| Medium \| High` του D13, αυτούσια στο Desk |
| `zohoMailSkippedRules` (D28) | `key` → έκβαση SKIPPED | η προεπιλεγμένη έκβαση των SKIPPED (D24) |

Το μοντέλο βλέπει **μόνο** τα `key` με τις περιγραφές τους — ποτέ Zoho ID ούτε
τιμή picklist. Η μετάφραση γίνεται deterministic στο `act`.

Η φόρμα ρυθμίσεων τις γεμίζει από τα discovery endpoints — η **μοναδική**
εξαίρεση του D23, on-demand και με ρητό αίτημα ανθρώπου:

```
GET /admin/discovery/mail/accounts
GET /admin/discovery/mail/folders?accountId=
GET /admin/discovery/mail/labels?accountId=
GET /admin/discovery/desk/organizations
GET /admin/discovery/desk/departments?orgId=
GET /admin/discovery/desk/priorities?orgId=     # D31 — DeskPriorityOption { value }
GET /admin/discovery/llm/models
```

Κάθε control της φόρμας δένει στο `control.type` του schema, ποτέ στο κλειδί
της ρύθμισης: το `priority-mapping-list` ζωγραφίζεται από το
`PriorityMappingList.vue` και τροφοδοτεί **και** το ιστορικό (`HistoryDiff`),
ώστε φόρμα και ιστορικό να λένε το ίδιο πράγμα με τα ίδια λόγια. Όταν το
discovery δεν απαντά ή γυρίζει κενή λίστα, το πεδίο πέφτει σε **ελεύθερο
κείμενο** με ορατή εξήγηση — ο έλεγχος γίνεται στο PUT
(`PRIORITY_NOT_IN_ORG`, 422).

## Ενέργειες χειριστή πάνω σε NEEDS_REVIEW (D33)

Τρία endpoints, όλα `POST` πάνω στο ίδιο μήνυμα, πίσω από τον ίδιο
`BearerGuard` με κάθε άλλο `/admin/*`:

```
POST /admin/messages/:zohoMessageId/actions/dismiss
POST /admin/messages/:zohoMessageId/actions/approve
POST /admin/messages/:zohoMessageId/actions/rerun
```

Μόνο πάνω σε μήνυμα με status `NEEDS_REVIEW`: η μετάβαση status είναι το
conditional update που κλειδώνει την ενέργεια, `404`/`409` όταν δεν γίνεται
δεκτή. Ζουν σε δικό τους `apps/api/src/admin/actions/`, ξεχωριστό από το
`AdminModule` — το **μόνο** σημείο των `/admin/*` που γράφει, στη Mongo και
στο Zoho· ο `MessagesController` των read-model endpoints δίπλα του μένει
αυστηρά read-only (D23).

Το **approve** κάνει μία ζωντανή ανάγνωση από το Zoho Mail — content και
συνημμένα, μέσα από τα ίδια `ZohoMailClient` methods και το ίδιο `normalize`
του pipeline — τη στιγμή της ενέργειας. Είναι η **δεύτερη** ρητή εξαίρεση στο
«καμία κλήση Zoho από το UI» του D23, μετά το discovery: on-demand, μετά από
ρητή ανθρώπινη ενέργεια, ποτέ ανά προβολή σελίδας.

Ο κοινός εφαρμοστής έκβασης — `applyDisposition`/`dispositionPlanFor` στο
`apps/api/src/processing/disposition-applier.ts` — βγήκε από το
`act.stage.ts` όταν απέκτησε δεύτερο και τρίτο καλούντα: τον
`dismiss.executor.ts` (έκβαση `skipped`) και τον `approve.executor.ts`
(έκβαση `ticketed`). Μία λογική «ετικέτα πριν από μετακίνηση, `markAsRead`
μόνο μετά από επιτυχή μετακίνηση» για κάθε μονοπάτι — δύο αντίγραφα θα
σήμαιναν ότι το ίδιο email μπορεί να τακτοποιηθεί αλλιώς ανάλογα με το ποιος
(pipeline ή χειριστής) το τακτοποίησε.

Στη λεπτομέρεια triage (`apps/web/app/pages/triage/[id].vue`), τα τρία
κουμπιά — Δημιουργία ticket, Απόρριψη, Ξανατρέξιμο — εμφανίζονται μόνο σε
`NEEDS_REVIEW`· ανενεργά με ορατή εξήγηση όταν το σκαλί λειτουργίας (D29) δεν
τα επιτρέπει, ποτέ κρυμμένα (D19: «δεν ξέρω» δεν είναι «όχι»). Ο guard ζει
στο `ActionsService`, όχι στο UI — το disabled είναι μόνο οπτικό.

## Replay lab (D34)

Offline backtest: υποψήφιο μοντέλο/θερμοκρασία/κατώφλια/λίστες τρέχουν πάνω
στα αποθηκευμένα `sentPrompt` (D30) του `classification_audit`, χωρίς καμία
δαχτυλιά στην παραγωγή.

### Αρχή απομόνωσης

`apps/api/src/replay/` δεν κάνει import κανέναν Zoho client — δομικά, όχι με
flag: ο executor δεν έχει καν `ZohoMailClient`/`ZohoDeskClient` στα
dependencies του, άρα δεν υπάρχει μονοπάτι κώδικα προς act/finalize. Το
`ReplayModule` εισάγει το `ClassificationModule` μόνο για τον
`OpenRouterClient` — ο `LlmClassifierService` δεν εισάγεται πουθενά, γιατί
εκείνος γράφει `classification_audit`. Ο replay executor ούτε διαβάζει το
`findLatestClassification` (θα συνέκρινε το χθες με το χθες) ούτε γράφει στο
`classification_audit` (θα δηλητηρίαζε το replay store της παραγωγής) — ο
processor γράφει μόνο στο `replay_runs`/`replay_results`.

Δικός του `CircuitBreaker` instance μέσα στον `ReplayExecutorService`
(σταθερές στον κώδικα, όχι ρύθμιση: `REPLAY_CIRCUIT_BREAKER_FAILURES = 5`,
`REPLAY_CIRCUIT_BREAKER_COOLDOWN_MS = 15 λεπτά`) — ένα χαλασμένο candidate
μοντέλο δεν ανοίγει τον breaker της παραγωγής. Δική του BullMQ ουρά
(`REPLAY_QUEUE_NAME = 'replay'`, `REPLAY_QUEUE_CONCURRENCY = 1`) στο ίδιο
Redis, δικό της connection στον `ReplayProcessor` όπως ο `TriageProcessor`
έχει το δικό του — το triage queue δεν περιμένει ποτέ πίσω από πείραμα.

### Endpoints (T89)

Όλα πίσω από τον ίδιο `BearerGuard`, στο `ReplayController`
(`apps/api/src/admin/replay.controller.ts`):

```
POST /admin/replay/preview       # 200, καμία εγγραφή — «τι θα κοστίσει»
POST /admin/replay                # δημιουργία run, 409 αν υπάρχει ήδη ενεργό
GET  /admin/replay                 # λίστα, σελιδοποιημένη
GET  /admin/replay/:id             # λεπτομέρεια run
GET  /admin/replay/:id/results     # diff ανά μήνυμα, σελιδοποιημένο, ?changed=
```

Το candidate config περνά τους ίδιους ελέγχους per-key του `PUT
/admin/settings` (D19)· ο έλεγχος `structured_outputs` (D10) τρέχει **μόνο**
στο `create`, όχι στο `preview` — το preview καλείται επανειλημμένα καθώς ο
χειριστής πειράζει φίλτρα, τα χρήματα ξοδεύονται στο create. Καμία
`sentPrompt` δεν φεύγει ποτέ από το `GET .../results` — whitelist πεδίων,
`auditId`/`zohoMessageId` ως σύνδεσμος προς το audit view (T73).

### Collections

`replay_runs` — το πείραμα: φίλτρα corpus, candidate config επιλυμένο
(πλήρες snapshot, όχι μόνο τα overrides), κατάσταση, μετρητές
(`matched/eligible/ineligible/processed/changed/failed`). Ευρετήριο
`{createdAt: -1}` για τη λίστα. Χωρίς TTL — ίδια πολιτική με το
`classification_audit`, διαγράφεται μόνο ρητά (μελλοντική απόφαση, χωρίς
`DELETE` endpoint ακόμη).

`replay_results` — μία γραμμή ανά μήνυμα: παλιά απόφαση (από το audit record
+ το τρέχον status/decisionPath του `processed_messages`), νέα απόφαση, diff
(`changed`, `changedFields[]`), usage tokens. Ευρετήριο `{runId: 1, changed:
1}` για το `GET .../results?changed=`. `strict: 'throw'` αντί για το σιωπηλό
drop της Mongoose — μια προσπάθεια να γραφτεί `sentPrompt` (ή άλλο άγνωστο
πεδίο) αποτυγχάνει με θόρυβο, όχι σιωπηλά. Χωρίς TTL.

### UI: `/replay`

Δύο σελίδες στο `apps/web/app/pages/replay/`: `index.vue` (φόρμα πειράματος
με προεπισκόπηση κόστους μέσω `ReplayRunForm.vue`, λίστα runs με
`ReplayRunCard.vue`) και `[id].vue` (η λεπτομέρεια ενός run, με τον πίνακα
diff `ReplayDiffTable.vue` — link στη λεπτομέρεια triage κάθε μηνύματος).
Κατάσταση στο `stores/replay.ts` (Pinia)· η πρόοδος ενός ενεργού run έρχεται
με polling, όχι websocket (D22), και το polling ζει μόνο όσο υπάρχει run που
τρέχει.

## Ο λόγος της απόφασης (D37)

Δύο πεδία στο `processed_messages`, γραμμένα από το `finalize` για κάθε
`SKIP` και κάθε `NEEDS_REVIEW`, με ρητό `null` σε `CREATE_TICKET`/
`APPEND_TO_TICKET` — ίδια σύμβαση με το `decision` και το `skippedRuleKey`:

- `decisionReason` — ο κωδικός του closed enum (η ένωση `SKIP_REASONS` +
  `NEEDS_REVIEW_REASONS`). Κλειδί ομαδοποίησης· πάνω του πατά το φίλτρο.
- `decisionDetail` — κωδικός διάγνωσης ελεύθερης μορφής (όνομα header,
  pattern ρύθμισης, `schema_miss …`). **Ποτέ περιεχόμενο email** — η εγγύηση
  επιβάλλεται στην πηγή (κανόνες, `parseClassification`), εδώ απλώς ταξιδεύει
  αυτούσιος στο wire.

Χωρίς default σε κανένα από τα δύο: τα ιστορικά documents δεν αποκτούν πεδίο
και διαβάζονται ως `null` («άγνωστος λόγος») — κανένα backfill, γιατί η
πληροφορία δεν υπάρχει πουθενά να ανακτηθεί.

`GET /admin/messages` παίρνει τρίτο query param `reason` (closed enum, άγνωστη
τιμή → `422`), στο ίδιο μοτίβο με το `decisionPath`. Κανένα index στο
`decisionReason`: το `decisionPath`, ίδιας τάξης φίλτρο, δεν έχει δικό του
index (μόνο το `status` συμμετέχει σε compound index) — δεν εισάγεται νέο
μοτίβο για ένα φίλτρο ίδιας τάξης.

## Κανόνες που ισχύουν παντού

- Κάθε log line φέρει `zohoMessageId` ως correlation id.
- **Ποτέ περιεχόμενο email στα logs** — μόνο IDs, decisions, μετρικές.
- Τα thresholds είναι env vars, όχι constants.
- Τίποτα δεν πάει στα σκουπίδια: σε αμφιβολία/σφάλμα/timeout → `NEEDS_REVIEW`.
