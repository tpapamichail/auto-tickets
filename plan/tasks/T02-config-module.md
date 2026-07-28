# T02 — Env schema (zod) & config module

    Status: done
    Phase: 1
    depends_on: T01
    blocks: T07, T08, T11, T16, T18, T21, T23, T24

## Στόχος

Όλες οι env vars validated με zod στο boot. **Το app κάνει crash αν λείπει
μεταβλητή** — καμία σιωπηλή default τιμή για κρίσιμες ρυθμίσεις.

## Αρχεία

- `src/config/env.schema.ts`
- `src/config/app-config.service.ts`
- `src/config/config.module.ts`
- `src/config/env.schema.spec.ts`

## Τι να κάνεις

1. zod schema που καλύπτει **κάθε** μεταβλητή του `.env.example` στο root.
   Χρησιμοποίησε το αρχείο ως πηγή αλήθειας για ονόματα και defaults.
2. Κανόνες validation που πρέπει να υπάρχουν:
   - `TOKEN_ENCRYPTION_KEY`: hex, **ακριβώς 64 χαρακτήρες** (32 bytes).
   - `LLM_*_CONFIDENCE_THRESHOLD`: number 0–1.
   - `SHADOW_MODE`, `REDIS_TLS`, `METRICS_REQUIRE_AUTH`,
     `OPENROUTER_VERIFY_MODEL_ON_BOOT`, `OPENROUTER_ENABLE_PROMPT_CACHE`:
     boolean coercion από `"true"`/`"false"`.
   - `BLOCKED_DOMAINS`, `DROP_SENDERS`: comma-separated → `string[]`,
     trimmed, lowercased, κενά φιλτραρισμένα.
   - Όλα τα `*_BASE_URL`: έγκυρο URL.
   - `ADMIN_BEARER_TOKEN`: min 16 χαρακτήρες.
3. `AppConfigService`: typed getters. **Καμία πρόσβαση σε `process.env`
   πουθενά αλλού στο codebase.**
4. `ConfigModule` global, ώστε να μη χρειάζεται import παντού.
5. Το μήνυμα σφάλματος στο crash να απαριθμεί **όλες** τις μεταβλητές που
   λείπουν ή είναι άκυρες, όχι μόνο την πρώτη.

## Acceptance

- Unit tests: έγκυρο env περνά· κάθε κατηγορία λάθους (λείπει, λάθος τύπος,
  threshold εκτός 0–1, κλειδί λάθος μήκους) αποτυγχάνει με σαφές μήνυμα.
- Test ότι το μήνυμα περιέχει **πολλαπλά** λάθη ταυτόχρονα.
- `pnpm build` καθαρό.

## Μην κάνεις

- Μη βάλεις defaults σε secrets (`ZOHO_*`, `OPENROUTER_API_KEY`,
  `TOKEN_ENCRYPTION_KEY`, `ADMIN_BEARER_TOKEN`) — πρέπει να σκάει.
- Μη διαβάσεις `.env` χειροκίνητα — χρησιμοποίησε `@nestjs/config`.
