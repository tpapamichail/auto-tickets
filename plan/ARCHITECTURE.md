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
                          # /settings, /history
        stores/           # Pinia: health, settings, discovery,
                          # dashboard, triage, history
        components/       # settings/, dashboard/, triage/ (D33: OperatorActions,
                          # ApproveDialog, OperatorActionsTrace στη λεπτομέρεια)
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
    repositories/
      processed-message.repository.ts
      thread-ticket-map.repository.ts
      oauth-token.repository.ts
      classification-audit.repository.ts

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
    actions/                     # D33 — το μόνο /admin/* που γράφει
      actions.module.ts
      actions.controller.ts      # POST .../actions/{dismiss,approve,rerun}
      actions.service.ts         # guards λειτουργίας, μετάφραση σε 404/409
      dismiss.executor.ts
      approve.executor.ts        # η δεύτερη ζωντανή ανάγνωση Mail (D23)
      rerun.executor.ts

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

## Κανόνες που ισχύουν παντού

- Κάθε log line φέρει `zohoMessageId` ως correlation id.
- **Ποτέ περιεχόμενο email στα logs** — μόνο IDs, decisions, μετρικές.
- Τα thresholds είναι env vars, όχι constants.
- Τίποτα δεν πάει στα σκουπίδια: σε αμφιβολία/σφάλμα/timeout → `NEEDS_REVIEW`.
