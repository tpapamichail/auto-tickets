# T18 — OpenRouter client + boot verification

    Status: todo
    Phase: 5
    depends_on: T02
    blocks: T20

## Στόχος

Χαζός wrapper πάνω από το OpenRouter (OpenAI-compatible), με έλεγχο στο boot
ότι το επιλεγμένο μοντέλο υποστηρίζει structured outputs
(δες `DECISIONS.md` D10).

## Αρχεία

- `src/classification/llm/openrouter.client.ts`
- `src/classification/llm/openrouter.client.spec.ts`

## Τι να κάνεις

1. Χρησιμοποίησε το **`openai` SDK** με `baseURL: OPENROUTER_BASE_URL` και
   `apiKey: OPENROUTER_API_KEY`. Headers attribution:
   `HTTP-Referer: OPENROUTER_APP_URL`, `X-Title: OPENROUTER_APP_TITLE`.
2. ```ts
   complete(p: {
     system: string;
     user: string;
     jsonSchema: object;
   }): Promise<{ raw: string; model: string; usage: Usage; latencyMs: number }>
   ```
   Στείλε `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`.
3. **Boot check** (αν `OPENROUTER_VERIFY_MODEL_ON_BOOT=true`):
   `GET {baseURL}/models` → βρες το `OPENROUTER_MODEL` → επιβεβαίωσε ότι το
   `supported_parameters` περιέχει `structured_outputs`.
   - Δεν βρέθηκε το μοντέλο → **crash** με μήνυμα που δείχνει το slug.
   - Βρέθηκε αλλά χωρίς `structured_outputs` → **crash** με ρητή εξήγηση ότι
     αλλιώς κάθε email θα κατέληγε σε `NEEDS_REVIEW`.
   - Αποτυχία δικτύου στο boot check → **warn και συνέχισε** (μην μπλοκάρεις
     το deploy επειδή έπεσε το OpenRouter· το circuit breaker καλύπτει το runtime).
4. Timeout `OPENROUTER_TIMEOUT_MS` (30s), retries `OPENROUTER_MAX_RETRIES` (2)
   με exponential backoff. Χωρίς retry σε 4xx πλην 429.
5. Αν `OPENROUTER_ENABLE_PROMPT_CACHE=true`, πρόσθεσε `cache_control` στο
   system block. Default off.
6. Επίστρεψε **πάντα** το `usage` (prompt/completion tokens) — το χρειάζεται
   το audit (T20).

## Acceptance

- Tests με nock: επιτυχής κλήση επιστρέφει raw + usage + latency.
- Test boot check: μοντέλο χωρίς `structured_outputs` → crash.
- Test boot check: άγνωστο slug → crash με το slug στο μήνυμα.
- Test boot check: network error → warn, **όχι** crash.
- Test 429 → retry → επιτυχία· 400 → **κανένα** retry.
- Test timeout → σφάλμα εντός του ορίου.

## Μην κάνεις

- Καμία λογική κατωφλίων/circuit breaker εδώ — ανήκει στο T20.
- Μη λογγάρεις το prompt ή την απάντηση — μόνο μετρικές.
- Μη μαντέψεις το `OPENROUTER_MODEL` slug — έρχεται από config.
