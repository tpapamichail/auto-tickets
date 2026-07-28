# T11 — Queue module (BullMQ)

    Status: done
    Phase: 3
    depends_on: T02
    blocks: T12, T13, T14, T15, T24

## Στόχος

Ένα BullMQ queue πάνω από Redis, με concurrency 3 και σωστό lifecycle.

## Αρχεία

- `src/queue/queue.module.ts`
- `src/queue/queue.constants.ts`
- `src/queue/queue.module.spec.ts`

## Τι να κάνεις

1. `ioredis` connection από config (`REDIS_HOST`, `REDIS_PORT`,
   `REDIS_PASSWORD`, `REDIS_TLS`). Ένα shared connection factory —
   το BullMQ χρειάζεται `maxRetriesPerRequest: null`.
2. Queue `triage` με:
   - `concurrency: QUEUE_CONCURRENCY` (default 3)
   - `attempts` + backoff exponential με jitter
   - `removeOnComplete: { age: 86400 }`, `removeOnFail: false`
3. **`jobId` = `zohoMessageId`** — δεύτερο επίπεδο dedup πάνω από το
   claim-before-work του Mongo.
4. Export τυποποιημένο `TriageJobData { zohoMessageId: string }` —
   **μόνο το ID**, όχι περιεχόμενο. Το job payload δεν πρέπει να κουβαλά email.
5. Εξέθεσε `getQueueDepth()` για τις μετρικές (T24).

## Acceptance

- Test ότι δύο `add()` με ίδιο `jobId` δίνουν **ένα** job.
- Test ότι η σύνδεση Redis διαβάζεται από config και όχι hardcoded.
- Test ότι το `TriageJobData` δεν έχει πεδίο για body/subject.

## Μην κάνεις

- Μη βάλεις το περιεχόμενο του email στο job payload — το φέρνει ο worker.
- Μην υλοποιήσεις τον worker εδώ (T15).
- Κανένα επιπλέον caching layer (non-goal).
