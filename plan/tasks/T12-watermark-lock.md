# T12 — Watermark store & distributed lock

    Status: done
    Phase: 3
    depends_on: T11
    blocks: T13

## Στόχος

Redis-backed watermark (τελευταίο `receivedTime` που είδαμε) και distributed
lock ώστε δύο instances να μην κάνουν poll ταυτόχρονα.

## Αρχεία

- `src/ingestion/watermark.store.ts`
- `src/ingestion/watermark.store.spec.ts`

## Τι να κάνεις

```ts
acquireLock(ttlMs: number): Promise<string | null>   // token ή null
releaseLock(token: string): Promise<void>
getWatermark(): Promise<Date | null>
setWatermark(d: Date): Promise<void>
```

### Lock
- `SET poller:lock <randomToken> NX PX <ttlMs>`.
- **Το release πρέπει να είναι Lua script** που ελέγχει ότι το token ταιριάζει
  πριν διαγράψει. Αλλιώς ένα αργό instance σβήνει το lock ενός άλλου.
- TTL: αρκετά μεγαλύτερο του αναμενόμενου poll cycle, ώστε να μη λήγει
  στη μέση· αλλά όχι τόσο ώστε ένα crash να μπλοκάρει για πολύ. Πρότεινε
  `POLL_INTERVAL_SECONDS * 3` σε ms.

### Watermark
- Κλειδί `poller:watermark`, τιμή ISO string.
- Ο **caller** εφαρμόζει το overlap των `POLL_OVERLAP_MINUTES` — το store
  επιστρέφει την ωμή τιμή. Κράτα το store χαζό.

## Acceptance

- Test ότι δεύτερο `acquireLock` πριν το release επιστρέφει `null`.
- Test ότι `releaseLock` με **λάθος token** δεν σβήνει το lock.
- Test ότι μετά τη λήξη του TTL το lock ξανα-αποκτάται.
- Round-trip test για το watermark (Date → Redis → Date, χωρίς απώλεια).

## Μην κάνεις

- Μη βασιστείς σε `DEL` χωρίς έλεγχο token.
- Μην εφαρμόσεις το overlap εδώ.
