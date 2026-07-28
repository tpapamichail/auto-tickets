# T06 — Repositories

    Status: done
    Phase: 1
    depends_on: T05
    blocks: T08, T13, T14, T16, T20, T21, T23

## Στόχος

Ένα repository ανά collection. Κανένα service δεν αγγίζει Mongoose models
απευθείας.

## Αρχεία

- `src/persistence/repositories/processed-message.repository.ts`
- `src/persistence/repositories/thread-ticket-map.repository.ts`
- `src/persistence/repositories/oauth-token.repository.ts`
- `src/persistence/repositories/classification-audit.repository.ts`
- `src/persistence/repositories/*.spec.ts`

## Τι να κάνεις

### `ProcessedMessageRepository`
```ts
claim(input: ClaimInput): Promise<boolean>  // true = πιάστηκε, false = ήδη υπάρχει
markStatus(zohoMessageId, patch: StatusPatch): Promise<void>
findStale(status: 'CLAIMED', olderThan: Date, limit: number): Promise<ProcessedMessage[]>
incrementAttempts(zohoMessageId): Promise<number>
findForReport(from: Date, to: Date): Promise<ProcessedMessage[]>
```

**`claim()` είναι το κρίσιμο σημείο.** Κάνει `insertOne` με status `CLAIMED`.
Πιάνει duplicate key error **11000** και επιστρέφει `false` — δεν το ξαναπετά.
Οποιοδήποτε άλλο σφάλμα ξαναπετιέται.

### `ThreadTicketMapRepository`
```ts
findByThreadId(threadId): Promise<ThreadTicketMap | null>
upsert(input): Promise<void>   // ανεκτικό σε duplicate key (race)
```

### `OAuthTokenRepository`
```ts
get(service: 'MAIL' | 'DESK'): Promise<StoredToken | null>
save(service: 'MAIL' | 'DESK', token: StoredToken): Promise<void>  // upsert
clear(service: 'MAIL' | 'DESK'): Promise<void>
```
Δύο ανεξάρτητες εγγραφές (D2). Το `clear('MAIL')` δεν αγγίζει το Desk.

### `ClassificationAuditRepository`
```ts
append(record: AuditRecord): Promise<void>
```
Append-only. **Καμία** μέθοδος update/delete.

## Acceptance

- Integration tests: `claim()` δεύτερη φορά επιστρέφει `false` χωρίς exception.
- Test ότι `claim()` **ξαναπετά** σφάλμα που δεν είναι 11000.
- `findStale` επιστρέφει μόνο εγγραφές παλαιότερες του κατωφλίου.
- `append` δεν εκθέτει τρόπο τροποποίησης υπάρχουσας εγγραφής.

## Μην κάνεις

- Καμία business logic στα repositories — μόνο πρόσβαση δεδομένων.
- Μη λογγάρεις περιεχόμενο email.
