# T13 — Poller service

    Status: done
    Phase: 3
    depends_on: T06, T09, T12
    blocks: T22

## Στόχος

Cron κάθε `POLL_INTERVAL_SECONDS`: σκάναρε τον φάκελο, κάνε claim, ένθεσε job.
**Κανένα μήνυμα δεν πρέπει να χαθεί.**

## Αρχεία

- `src/ingestion/poller.service.ts`
- `src/ingestion/poller.service.spec.ts`
- `src/ingestion/ingestion.module.ts`

## Τι να κάνεις

Κύκλος:

1. `acquireLock()` — αν `null`, **σιωπηλή έξοδος** (άλλο instance τρέχει).
   Log σε `debug`, όχι `warn`.
2. Υπολόγισε το κατώφλι: `watermark - POLL_OVERLAP_MINUTES`.
   Αν δεν υπάρχει watermark, πάρε μόνο την πρώτη σελίδα (cold start).
3. **Client-side paging** (δες `DECISIONS.md` D8):
   ```
   start = 1
   loop:
     page = listMessages({ folderId, start, limit: POLL_PAGE_SIZE })
     αν page κενή → break
     για κάθε μήνυμα:
        αν receivedTime < κατώφλι → σήμανε reachedWatermark, break
        claim + enqueue
     αν reachedWatermark ή ++pageCount >= POLL_MAX_PAGES → break
     start += POLL_PAGE_SIZE
   ```
   Αν φτάσεις το `POLL_MAX_PAGES` **χωρίς** να πιάσεις το watermark, κάνε
   `log.warn` με το πλήθος — σημαίνει backlog μεγαλύτερο του ορίου.
4. Ανά μήνυμα: `processedMessageRepo.claim(...)`.
   - `true` → `queue.add(TRIAGE, { zohoMessageId }, { jobId: zohoMessageId })`
   - `false` → skip **σιωπηλά** (ήδη πιασμένο)
5. Ενημέρωσε το watermark στο **μέγιστο** `receivedTime` που είδες σε αυτόν
   τον κύκλο, **μόνο** αν ο κύκλος τελείωσε χωρίς σφάλμα.
6. `releaseLock()` σε `finally`.

**Σειρά claim → enqueue:** πρώτα claim, μετά enqueue. Αν πέσει ενδιάμεσα, το
μήνυμα μένει `CLAIMED` και το μαζεύει ο reaper (T14).

## Acceptance

- Test: 120 μηνύματα με `POLL_PAGE_SIZE=50` → 3 σελίδες, όλα enqueued.
- Test: μηνύματα παλαιότερα του κατωφλίου σταματούν το paging.
- Test: `claim` επιστρέφει `false` → **δεν** γίνεται enqueue.
- Test: lock κατειλημμένο → καμία κλήση στο Mail API.
- Test: σφάλμα στη μέση → το watermark **δεν** προχωρά (αλλιώς θα χάναμε τα
  υπόλοιπα στον επόμενο κύκλο).
- Test: `POLL_MAX_PAGES` όριο → warn log.

## Μην κάνεις

- Μην εμπιστευτείς το `limit` ως hard cap — πρέπει να κάνεις paging (D8).
- Μη φέρεις περιεχόμενο μηνύματος εδώ — μόνο τα summaries. Το body το φέρνει
  ο worker.
- Μην προχωρήσεις το watermark σε αποτυχία.
