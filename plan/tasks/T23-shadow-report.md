# T23 — Admin shadow-report endpoint

    Status: done
    Phase: 6
    depends_on: T02, T06
    blocks: —

## Στόχος

`GET /admin/shadow-report?from=&to=` — το εργαλείο με το οποίο θα αποφασίσεις
αν το `SHADOW_MODE` μπορεί να κλείσει.

## Αρχεία

- `src/admin/admin.module.ts`
- `src/admin/bearer.guard.ts`
- `src/admin/admin.controller.ts`
- `src/admin/shadow-report.service.ts`
- `src/admin/shadow-report.service.spec.ts`

## Τι να κάνεις

### `BearerGuard`
Static bearer token από `ADMIN_BEARER_TOKEN` (non-goal: οτιδήποτε πιο σύνθετο).
Σύγκριση **timing-safe** (`crypto.timingSafeEqual`), όχι `===`.
Λείπον/λάθος token → 401.

### Endpoint
Query: `from`, `to` (ISO dates, validated· default τελευταίες 24 ώρες).
Απάντηση:
```ts
{
  range: { from, to },
  totals: { CREATE_TICKET, APPEND_TO_TICKET, NEEDS_REVIEW, SKIP, FAILED },
  byDecisionPath: { RULE, THREAD_MATCH, LLM, FALLBACK },
  confidenceDistribution: [{ bucket: '0.0-0.1', count: n }, ...],  // 10 buckets
  lowestConfidence: [{ zohoMessageId, subject, confidence, decision }],  // 20
}
```

`lowestConfidence` = τα **20 χαμηλότερα** confidence με subject — αυτά
δείχνουν πού αστοχεί το prompt.

## Acceptance

- Test: χωρίς token → 401· με λάθος token → 401· με σωστό → 200.
- Test: το guard χρησιμοποιεί timing-safe σύγκριση.
- Test: άκυρο `from`/`to` → 400 με σαφές μήνυμα.
- Test: τα totals αθροίζουν στο πλήθος των εγγραφών του διαστήματος.
- Test: `lowestConfidence` επιστρέφει το πολύ 20, ταξινομημένα αύξουσα.

## Μην κάνεις

- **Μην επιστρέψεις περιεχόμενο email** — μόνο subject, IDs, μετρικές.
- Μη φτιάξεις UI ή HTML (non-goal) — JSON μόνο.
- Μην προσθέσεις authentication πέρα από το static bearer token (non-goal).
