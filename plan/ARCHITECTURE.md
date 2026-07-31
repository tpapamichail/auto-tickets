# Αρχιτεκτονική

## Αρχή σχεδίασης

- `processing/` **ορχηστρώνει** — δεν ξέρει λεπτομέρειες Zoho.
- `zoho/*` clients είναι **χαζοί HTTP wrappers** — καμία business logic.
- `classification/` είναι **pure** — normalized input → decision, κανένα I/O προς Zoho.
- Η πηγή αλήθειας είναι το **Mongo**, όχι ο φάκελος email.
- Το UI είναι **καταναλωτής του admin API** — διαβάζει το read-model της
  Mongo μέσω proxy, ποτέ ζωντανό Zoho (D23).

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
        components/       # settings/, dashboard/, triage/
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
```
Header `orgId` σε κάθε κλήση.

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

## Ροή pipeline

```
fetchContent → normalize → redact → ruleEngine → [llmClassifier] → decide → act → finalize
```

`finalize` γράφει πάντα στο Mongo **πρώτα**· η μετακίνηση του email γίνεται
τελευταία και η αποτυχία της δεν αλλάζει το status.

## Κανόνες που ισχύουν παντού

- Κάθε log line φέρει `zohoMessageId` ως correlation id.
- **Ποτέ περιεχόμενο email στα logs** — μόνο IDs, decisions, μετρικές.
- Τα thresholds είναι env vars, όχι constants.
- Τίποτα δεν πάει στα σκουπίδια: σε αμφιβολία/σφάλμα/timeout → `NEEDS_REVIEW`.
