# T22 — Pipeline wiring & finalize

    Status: done
    Phase: 6
    depends_on: T15, T16, T20, T21
    blocks: T25

## Στόχος

Σύνδεση όλων των stages σε λειτουργική pipeline. Πρώτο σημείο όπου το σύστημα
δουλεύει end-to-end.

## Αρχεία

- `src/processing/stages/fetch-content.stage.ts`
- `src/processing/stages/normalize.stage.ts`
- `src/processing/stages/rule.stage.ts`
- `src/processing/stages/llm.stage.ts`
- `src/processing/stages/decide.stage.ts`
- `src/processing/stages/finalize.stage.ts`
- `src/processing/triage.processor.ts` (επέκταση του T15)
- `test/e2e/pipeline.e2e-spec.ts`

## Τι να κάνεις

```
fetchContent → normalize → redact → ruleEngine → [llmClassifier] → decide → act → finalize
```

1. **fetchContent** — `getContent()` + `getOriginalMessage()` (για headers).
   Αποτυχία του `originalmessage` **δεν** είναι fatal (δες T16).
2. **normalize** — T03 utils με `MAX_CONTENT_CHARS`.
3. **redact** — T04. Κράτα **και τα δύο**: πλήρες (→ Desk) και redacted (→ LLM).
4. **rule** — T16. Αν επιστρέψει outcome, παράκαμψε το LLM και θέσε
   `decisionPath: 'RULE'` ή `'THREAD_MATCH'`.
5. **llm** — T20 μόνο αν ο rule engine επέστρεψε `null`. `decisionPath: 'LLM'`.
   Αν το circuit breaker είναι ανοιχτό ή υπήρξε σφάλμα → `decisionPath: 'FALLBACK'`.
6. **decide** — μετάφραση σε `Decision` (closed enum, δικός μας κώδικας).
7. **act** — T21.
8. **finalize** — δες παρακάτω.

### finalize — κρίσιμη σειρά
1. Ενημέρωσε το `processed_messages`: τελικό `status`, `decisionPath`,
   `decision`, `deskTicketId`, `shadowMode`.
2. **Μόνο μετά** γίνεται η μετακίνηση του email (ήδη στο act stage).
3. Αποτυχία της μετακίνησης **δεν αλλάζει το status** — log `warn` και τέλος.
   Το Mongo είναι η πηγή αλήθειας, όχι ο φάκελος.

### Χειρισμός σφαλμάτων στον worker
Ανεπανόρθωτο σφάλμα σε οποιοδήποτε stage → status `NEEDS_REVIEW` (όχι
`FAILED`), ώστε να το δει άνθρωπος. `FAILED` μόνο μετά την εξάντληση των
retries του BullMQ.

## Acceptance

- E2E test σε **shadow mode** με mocked Zoho + mocked LLM: 10 fixtures
  περνούν όλη την pipeline και το `processed_messages` γεμίζει με τα σωστά
  statuses και `shadowMode: true`.
- Test: rule match → **καμία** κλήση LLM.
- Test: αποτυχία `moveToFolder` → status **παραμένει** αυτό που γράφτηκε.
- Test: exception σε stage → `NEEDS_REVIEW`, όχι σιωπηλή απόρριψη.
- Test: κάθε log line της pipeline φέρει `zohoMessageId`.
- Test: το πλήρες κείμενο πάει στο Desk, το redacted στο LLM (δύο διαφορετικά
  strings, επιβεβαιωμένα στα mocks).

## Μην κάνεις

- Μη γράψεις το Mongo **μετά** τη μετακίνηση.
- Μη μετατρέψεις σφάλμα σε `SKIP` — ποτέ σιωπηλή απόρριψη.
