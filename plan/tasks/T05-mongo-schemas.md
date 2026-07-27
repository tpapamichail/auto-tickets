# T05 — Mongo schemas & indexes

    Status: done
    Phase: 1
    depends_on: T01
    blocks: T06

## Στόχος

Τα τέσσερα collections με τα σωστά indexes. Το `processed_messages` είναι ο
πυρήνας του idempotency.

## Αρχεία

- `src/persistence/schemas/processed-message.schema.ts`
- `src/persistence/schemas/thread-ticket-map.schema.ts`
- `src/persistence/schemas/oauth-token.schema.ts`
- `src/persistence/schemas/classification-audit.schema.ts`
- `src/persistence/persistence.module.ts`

## Τι να κάνεις

### `processed_messages`
```ts
zohoMessageId: string;   // UNIQUE INDEX, sparse: false  ← κρίσιμο
zohoThreadId: string;    // indexed
folderId: string;
fromAddress: string;
subject: string;
receivedTime: Date;      // indexed
status: 'CLAIMED' | 'CLASSIFIED' | 'TICKETED' | 'APPENDED'
      | 'SKIPPED' | 'NEEDS_REVIEW' | 'FAILED';
decisionPath: 'RULE' | 'LLM' | 'THREAD_MATCH' | 'FALLBACK' | null;
decision: ClassificationResult | null;
deskTicketId: string | null;
attempts: number;
lastError: string | null;
shadowMode: boolean;
createdAt, updatedAt
```
> `decisionPath` παίρνει και `'FALLBACK'` (circuit breaker / σφάλμα → review)
> και είναι nullable για εγγραφές που σταμάτησαν στο `CLAIMED`.

Πρόσθεσε compound index `{ status: 1, updatedAt: 1 }` — το χρειάζεται ο
claim reaper (T14).

### `thread_ticket_map`
`zohoThreadId` UNIQUE INDEX, `deskTicketId`, `contactId | null`, `createdAt`.

### `oauth_tokens`
`service: 'MAIL' | 'DESK'` UNIQUE INDEX (δες `DECISIONS.md` D2 — **δύο**
εγγραφές, ένα access token ανά service), `accessToken` (κρυπτογραφημένο),
`expiresAt`, `updatedAt`.

### `classification_audit`
Append-only: `zohoMessageId`, `redactedInput`, `rawResponse`, `parsedResult`,
`model`, `inputTokens`, `outputTokens`, `latencyMs`, `promptVersion`,
`createdAt`.

## Acceptance

- Integration test με mongodb-memory-server (ή τοπική Mongo): δεύτερο
  `insertOne` με ίδιο `zohoMessageId` πετά **duplicate key error (11000)**.
- Το ίδιο για `zohoThreadId` στο `thread_ticket_map`.
- Test ότι τα indexes δημιουργούνται στο boot.

## Μην κάνεις

- Μην κάνεις το `zohoMessageId` sparse — θα κατέρρεε το idempotency.
- Μη βάλεις TTL index στο `classification_audit` — είναι append-only ιστορικό.
