# T24 — Health, metrics, graceful shutdown

    Status: done
    Phase: 7
    depends_on: T02, T11
    blocks: —

## Στόχος

Λειτουργική ωριμότητα: health checks, Prometheus metrics, καθαρό κλείσιμο.

## Αρχεία

- `src/health/health.module.ts`, `src/health/health.controller.ts`
- `src/metrics/metrics.module.ts`, `src/metrics/metrics.service.ts`,
  `src/metrics/metrics.controller.ts`
- `src/main.ts` (επέκταση)
- `src/health/health.controller.spec.ts`
- `src/metrics/metrics.service.spec.ts`

## Τι να κάνεις

### Health (`@nestjs/terminus`)
- `GET /health` → Mongo ping + Redis ping.
- `GET /health/ready` → τα παραπάνω **και** ότι ο BullMQ worker τρέχει.
- Αποτυχία → 503 με ποιο component έπεσε.

### Metrics (`prom-client`) — `GET /metrics`
| Μετρική | Τύπος | Labels |
|---|---|---|
| `triage_messages_total` | counter | `decision`, `decision_path`, `shadow_mode` |
| `triage_llm_latency_ms` | histogram | `model` |
| `triage_llm_tokens_total` | counter | `model`, `kind` (input/output) |
| `triage_queue_depth` | gauge | — |
| `triage_failures_total` | counter | `stage` |
| `triage_circuit_breaker_open` | gauge | — |
| `triage_poll_cycle_ms` | histogram | — |

Αν `METRICS_REQUIRE_AUTH=true`, προστάτευσε το `/metrics` με τον ίδιο
`BearerGuard` του T23.

### Graceful shutdown
- `app.enableShutdownHooks()`.
- Ο BullMQ worker **τελειώνει τα εν εξελίξει jobs** πριν κλείσει
  (`worker.close()` χωρίς force).
- Κλείσιμο Mongo και Redis connections.
- Ο poller σταματά να ξεκινά νέους κύκλους και αφήνει το lock.
- Όριο χρόνου, ώστε να μην κρεμάει το SIGTERM επ' άπειρον.

### Logging (pino)
Structured JSON. Correlation id `zohoMessageId` σε κάθε line της pipeline.
**Ποτέ περιεχόμενο email.** Πρόσθεσε redaction paths στο pino config για
`authorization`, `accessToken`, `refresh_token`, `apiKey`.

## Acceptance

- Test: `/health` με πεσμένη Mongo → 503 και ονομάζει το component.
- Test: `/metrics` επιστρέφει έγκυρο Prometheus format.
- Test: `/metrics` με `METRICS_REQUIRE_AUTH=true` και χωρίς token → 401.
- Test: SIGTERM με 2 jobs σε εξέλιξη → και τα δύο ολοκληρώνονται πριν το exit.
- Test: το pino config σβήνει το `authorization` header.

## Μην κάνεις

- Μη λογγάρεις tokens ή περιεχόμενο.
- Μη φτιάξεις dashboard ή UI (non-goal).
