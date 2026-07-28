# T14 — Claim reaper

    Status: done
    Phase: 3
    depends_on: T06, T11
    blocks: —

## Στόχος

Κλείσιμο του κενού του claim-before-work (δες `DECISIONS.md` D9): αν το app
πέσει ανάμεσα σε `claim()` και `enqueue`, το μήνυμα μένει `CLAIMED` για πάντα
και **χάνεται σιωπηλά**.

## Αρχεία

- `src/ingestion/claim-reaper.service.ts`
- `src/ingestion/claim-reaper.service.spec.ts`

## Τι να κάνεις

Cron (πιο αραιά από τον poller — π.χ. κάθε 5'):

1. `findStale('CLAIMED', now - CLAIM_REAPER_STALE_MINUTES, limit)`.
2. Για κάθε εγγραφή:
   - `incrementAttempts()`
   - αν `attempts` > όριο (π.χ. 5) → status `FAILED` + `lastError` + **alert log**
   - αλλιώς → ξανα-enqueue με `jobId: zohoMessageId`
3. Log `info` με το πλήθος όσων ανακτήθηκαν — αν είναι σταθερά >0, κάτι
   άλλο πάει στραβά.

Χρησιμοποίησε το compound index `{ status, updatedAt }` του T05.

**Προσοχή στο race:** αν το job υπάρχει ήδη στην ουρά, το `jobId` dedup του
BullMQ το απορρίπτει αθόρυβα. Αυτό είναι αποδεκτό και επιθυμητό.

## Acceptance

- Test: εγγραφή `CLAIMED` παλαιότερη του κατωφλίου → ξανα-enqueued.
- Test: εγγραφή `CLAIMED` **νεότερη** του κατωφλίου → αγγίζεται.
- Test: εγγραφή σε άλλο status (`TICKETED`, `SKIPPED`) → δεν αγγίζεται.
- Test: μετά από N αποτυχίες → `FAILED`, όχι ατέρμονο loop.

## Μην κάνεις

- Μη διαγράψεις εγγραφές — άλλαξε μόνο status.
- Μην τρέχεις τόσο συχνά ώστε να ανταγωνίζεσαι τον poller.
