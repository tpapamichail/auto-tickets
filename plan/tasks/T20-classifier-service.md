# T20 — Classifier service + audit

    Status: done
    Phase: 5
    depends_on: T06, T18, T19
    blocks: T22

## Στόχος

Από redacted κείμενο σε απόφαση, με κατώφλια, circuit breaker και πλήρες
audit trail. **Ποτέ δεν πετά** — κάθε αποτυχία γίνεται `NEEDS_REVIEW`.

## Αρχεία

- `src/classification/llm/classifier.service.ts`
- `src/classification/llm/circuit-breaker.ts`
- `src/classification/llm/classifier.service.spec.ts`

## Τι να κάνεις

```ts
classify(ctx: PipelineContext): Promise<Decision>
```

### Κατώφλια (από config, **όχι** constants)
```
isSupportRequest && confidence >= LLM_SUPPORT_CONFIDENCE_THRESHOLD      → CREATE_TICKET
isSupportRequest && confidence <  LLM_SUPPORT_CONFIDENCE_THRESHOLD      → NEEDS_REVIEW
!isSupportRequest && confidence >= LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD → SKIP
!isSupportRequest && confidence <  LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD → NEEDS_REVIEW
```

### Χειρισμός αποτυχιών — **όλα** καταλήγουν `NEEDS_REVIEW`
- Απάντηση δεν περνά το zod schema → `NEEDS_REVIEW`. **Ποτέ** fallback σε
  default απόφαση.
- Απάντηση δεν είναι έγκυρο JSON → `NEEDS_REVIEW`.
- Timeout / network error μετά τα retries → `NEEDS_REVIEW`.
- Circuit breaker ανοιχτό → `NEEDS_REVIEW` **χωρίς** κλήση.

### Circuit breaker
- `LLM_CIRCUIT_BREAKER_FAILURES` (5) **συνεχόμενες** αποτυχίες → ανοίγει.
- Μένει ανοιχτό για `LLM_CIRCUIT_BREAKER_COOLDOWN_MS` (10').
- Μία επιτυχία μηδενίζει τον μετρητή.
- Μια *έγκυρη* απάντηση με χαμηλό confidence **δεν** είναι αποτυχία.
- Log `warn` στο άνοιγμα, `info` στο κλείσιμο.

### Audit — γράψε **πάντα**, ακόμη και σε αποτυχία
`zohoMessageId`, `redactedInput`, `rawResponse`, `parsedResult | null`,
`model`, `inputTokens`, `outputTokens`, `latencyMs`, `PROMPT_VERSION`.

> Χωρίς αυτό δεν μπορείς να κάνεις iterate στο prompt. Η εγγραφή audit
> **δεν** πρέπει να μπλοκάρει την απόφαση: αν αποτύχει, log `error` και
> προχώρα.

## Acceptance

- Test ανά τεταρτημόριο των κατωφλίων (4 tests).
- Test: απάντηση εκτός schema → `NEEDS_REVIEW`, audit γραμμένο με
  `parsedResult: null`.
- Test: 5 συνεχόμενες αποτυχίες → 6η κλήση **δεν** αγγίζει το HTTP layer.
- Test: μετά το cooldown ξαναπροσπαθεί.
- Test: επιτυχία στη μέση μηδενίζει τον μετρητή.
- Test: χαμηλό confidence **δεν** αυξάνει τον μετρητή του breaker.
- Test: το `classify` **ποτέ** δεν πετά exception, ό,τι κι αν συμβεί.
- Test: αποτυχία εγγραφής audit δεν αλλάζει την απόφαση.

## Μην κάνεις

- Μη βάλεις κατώφλια ως constants — env vars (προδιαγραφή §6).
- Μη στείλεις ποτέ το **μη** redacted κείμενο στο LLM.
- Μη λογγάρεις το περιεχόμενο — μόνο IDs, decision, confidence, tokens.
