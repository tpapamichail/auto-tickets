# Runbook — Zoho Mail → Zoho Desk AI Triage

Ένα section ανά σενάριο: **συμπτώματα → διάγνωση → ενέργεια**. Κάθε βήμα είναι
εκτελέσιμη εντολή ή συγκεκριμένο query — ποτέ «ελέγξτε τα logs».

Για setup και τον πίνακα μεταβλητών: [`../README.md`](../README.md).

---

## Προετοιμασία του τερματικού

Όλες οι εντολές παρακάτω υποθέτουν αυτά:

```bash
cd /path/to/auto-tickets

export BASE_URL=http://localhost:3000        # το api
export UI_URL=http://localhost:3001          # το UI του χειριστή
export ENV_FILE=apps/api/.env                # D21: το .env ζει στο apps/api

export ADMIN_TOKEN="$(grep '^ADMIN_BEARER_TOKEN=' "$ENV_FILE" | cut -d= -f2-)"
export REDIS_PW="$(grep '^REDIS_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"

# docker compose — χωρίς --env-file δεν βρίσκει το REDIS_PASSWORD και σταματά.
# Για σκέτο up/down/ps/logs υπάρχουν έτοιμα: pnpm infra:up | infra:down |
# infra:ps | infra:logs. Η `dc` χρειάζεται για ό,τι θέλει service και args.
dc() { docker compose --env-file "$ENV_FILE" "$@"; }

# mongosh μέσα στο container (δεν χρειάζεται τοπική εγκατάσταση)
m() { dc exec -T mongo mongosh --quiet \
        "mongodb://localhost:27017/zoho-triage" --eval "$1"; }

# redis-cli μέσα στο container
r() { dc exec -T redis redis-cli -a "$REDIS_PW" --no-auth-warning "$@"; }

# μία μετρική από το scrape
metric() { curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/metrics" | grep -E "^$1"; }
```

> Αν το `MONGO_URI` δείχνει αλλού από `localhost:27017/zoho-triage`, άλλαξε
> ανάλογα το URI στη συνάρτηση `m`.

Γρήγορος έλεγχος ότι όλα δουλεύουν:

```bash
m 'db.getCollectionNames()'
# → processed_messages, oauth_tokens, classification_audit, thread_ticket_map,
#   app_settings, settings_history

r PING                     # → PONG
metric triage_ | wc -l     # → 17 ή περισσότερες γραμμές

curl -s -o /dev/null -w '%{http_code}\n' "$UI_URL"                    # → 200
curl -s -o /dev/null -w '%{http_code}\n' "$UI_URL/api/admin/stats"    # → 200
```

Η τελευταία γραμμή ελέγχει τον proxy του UI (D22) — `401` σημαίνει λάθος ή
απόν `NUXT_ADMIN_BEARER_TOKEN` στο `apps/web/.env`, `502` ότι το api δεν
απαντά.

---

## 0. Φρέσκια εγκατάσταση — από το μηδέν στο πρώτο μήνυμα

Το σύστημα **δεν** ρυθμίζεται με curl στο admin API, ούτε γεμίζοντας το `.env`
με folder IDs. Σηκώνεται αρύθμιστο (`UNCONFIGURED`, D18) και ρυθμίζεται από το
UI. Στο `.env` μένουν μόνο τα bootstrap: υποδομή, secrets, region (D17).

### Βήματα

```bash
# 1. Εξαρτήσεις και τα δύο αρχεία env
pnpm install
cp apps/api/.env.example apps/api/.env    # συμπλήρωσε: MONGO_URI, REDIS_PASSWORD,
                                          # TOKEN_ENCRYPTION_KEY, ADMIN_BEARER_TOKEN,
                                          # ZOHO_CLIENT_*, ZOHO_*_REFRESH_TOKEN,
                                          # OPENROUTER_API_KEY
cp apps/web/.env.example apps/web/.env    # NUXT_ADMIN_BEARER_TOKEN = το ίδιο token

# 2. Υποδομή
pnpm infra:up && pnpm infra:ps            # και τα δύο "healthy"

# 3. Οι φάκελοι εργασίας στο Zoho Mail (idempotent, D15/D16)
pnpm zoho:discover --create-folders

# 4. api + web
pnpm dev
```

Χωρίς watch mode, αντί για το βήμα 4:

```bash
pnpm build
pnpm start:prod                                            # api → :3000
HOST=127.0.0.1 PORT=3001 pnpm --filter @auto-tickets/web preview   # web → :3001
```

Το `PORT` είναι υποχρεωτικό (ο Nitro θα έπιανε αλλιώς την 3000 του api), το
`HOST` επίσης (χωρίς αυτό το UI ακούει σε όλο το δίκτυο, χωρίς authentication),
και το
`pnpm start:prod` πρέπει να μείνει ως έχει: το `.env` του api αναζητείται στο
cwd, οπότε ένα `node apps/api/dist/main` από τη ρίζα δεν το βρίσκει.

Λεπτομέρειες ανά βήμα (Zoho OAuth, κλειδιά, scopes): [`../README.md`](../README.md).

### Η ρύθμιση

Άνοιξε το **`$UI_URL/settings`**. Στην κορυφή υπάρχει προειδοποιητικό banner
που απαριθμεί τι λείπει — τα ίδια `problems` που δίνει το `/health/ready`. Όταν
όλα είναι εντάξει το banner **εξαφανίζεται**· δεν υπάρχει μόνιμο «όλα καλά».

Κάθε πεδίο με discovery είναι λίστα, όχι ελεύθερο κείμενο: λογαριασμός Mail,
οι τέσσερις φάκελοι, Desk org, τμήμα, μοντέλο OpenRouter. Η λίστα γεμίζει
**ζωντανά** από το Zoho/OpenRouter — δεν αντιγράφεις IDs στο χέρι, και δεν
μπορείς να διαλέξεις κάτι που δεν υπάρχει.

Τρεις ρυθμίσεις (`ZOHO_MAIL_{REVIEW,TICKETED,SKIPPED}_DISPOSITION`) ελέγχουν
αν κάθε έκβαση μετακινεί (`move`, προεπιλογή — ίδια συμπεριφορά με πριν),
βάζει ετικέτα (`label`) ή και τα δύο (`both`) (D24). Σε φρέσκια εγκατάσταση
μην τ' αγγίξεις — μείνε στο `move`, το ίδιο default που δίνει το
`.env.example`. Αν δοκιμάσεις `label`/`both`, η λίστα ετικετών του πεδίου
χρειάζεται το scope `ZohoMail.tags.READ` στο Mail token — ζωντανά
επιβεβαιωμένο (2026-07-30, D24). Αν το token σου δεν το έχει ακόμη, η λίστα
δείχνει σφάλμα discovery (δες σενάριο 5, «`mail/labels` απαντά `502`») και
το πεδίο πέφτει σε ελεύθερο κείμενο· βάλε το `labelId` με το χέρι.

Πάτα **Αποθήκευση**. Το api επικυρώνει πριν γράψει (D19):

| Απάντηση | Τι σημαίνει |
|---|---|
| `200` | Γράφτηκε. Η απάντηση λέει και αν το σύστημα είναι πλέον `ready`. |
| `400` | Λάθος τύπος ή εύρος σε κάποιο πεδίο — το UI το δείχνει πάνω στο πεδίο. |
| `422` | Η τιμή δείχνει σε πράγμα που δεν υπάρχει (folder, org, department, μοντέλο), **ή** λείπει ό,τι ζητά το disposition (φάκελος/ετικέτα, D24). |
| `409` | Κάποιος άλλος πρόλαβε να αλλάξει τις ρυθμίσεις. Ξαναφόρτωσε και ξαναδοκίμασε. |

### Επιβεβαίωση

```bash
curl -s "$BASE_URL/health/ready" | jq '.status'    # → "ok"
metric triage_settings_ready                       # → 1
```

**Χωρίς restart.** Το gate αίρεται μόνο του μέσα σε 30'' (TTL cache, D17): ο
poller ξαναρχίζει να σαρώνει και ο worker παύει να αναβάλλει τα jobs.

Το πρώτο μήνυμα εμφανίζεται στο **`$UI_URL/triage`** μέσα σε έναν κύκλο
polling (default 90''). Αν δεν εμφανιστεί, σενάριο 12.

> **Πρώτη φορά: μείνε σε shadow mode.** Το `SHADOW_MODE` είναι `true` by
> default και ελέγχεται από το ίδιο UI. Η pipeline τρέχει ολόκληρη, το
> dashboard γεμίζει, αλλά **τίποτα** δεν γράφεται σε Zoho Desk/Mail. Η έξοδος
> γίνεται σε **δύο** βήματα, με ενδιάμεσο σκαλί όπου μπαίνουν ετικέτες χωρίς
> να παράγονται tickets (`DESK_WRITES_ENABLED=false`, D29) — σενάριο 8, όχι
> βήμα εγκατάστασης.

---

## 1. Το `/health` επιστρέφει 503

### Συμπτώματα

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$BASE_URL/health"   # → 503
```

### Διάγνωση

**Το σώμα της απάντησης ονομάζει το component που έπεσε** — δεν χρειάζεται
μαντεψιά:

```bash
curl -s "$BASE_URL/health" | jq '.error'
```

Πιθανά κλειδιά: `mongodb`, `redis` (στο `/health`), και επιπλέον
`triage_worker` και `settings` (μόνο στο `/health/ready`).

Η διάκριση είναι σκόπιμη: το `/health` είναι **liveness** (μη κάνεις restart
loop σε στιγμιαίο shutdown), το `/health/ready` είναι **readiness** (βγάλε το
instance από το load balancing όταν δεν μπορεί να δουλέψει μηνύματα):

```bash
curl -s "$BASE_URL/health/ready" | jq '.error'
```

### Ενέργεια ανά component

**`mongodb` down** — ο έλεγχος είναι `ping` με όριο 1500 ms:

```bash
dc ps mongo
m 'db.adminCommand({ping:1})'          # → { ok: 1 }
dc logs --tail=50 mongo
dc restart mongo
```

**`redis` down** — ο έλεγχος κάνει `PING` πάνω στο **ίδιο** connection του
BullMQ (ένα ξεχωριστό connection θα μπορούσε να λέει ψέματα), με όριο 1500 ms:

```bash
dc ps redis
r PING                                  # → PONG
r CONFIG GET maxmemory-policy           # → πρέπει να είναι noeviction
dc logs --tail=50 redis
dc restart redis
```

> Το `maxmemory-policy` **πρέπει** να είναι `noeviction`. Με eviction, το
> BullMQ χάνει jobs και locks **σιωπηλά** — ακριβώς το είδος απώλειας που όλη
> η σχεδίαση αποφεύγει.

**`triage_worker` down** (μόνο στο `/health/ready`) — ο BullMQ worker δεν
υπάρχει ή έχει σταματήσει. Το Mongo και το Redis μπορεί να απαντούν κανονικά
ενώ η ουρά γεμίζει σιωπηλά:

```bash
metric triage_queue_depth              # ανεβαίνει χωρίς να πέφτει;
```

Ο worker δεν ξαναξεκινά μόνος του μετά από shutdown — **restart του process**.
Αν πέφτει επανειλημμένα, το `triage_failures_total{stage="…"}` δείχνει πού:

```bash
metric 'triage_failures_total'
```

**`settings` down** (μόνο στο `/health/ready`) — κατάσταση `UNCONFIGURED`
(D18): λείπει υποχρεωτική λειτουργική ρύθμιση, ή ένα folder id / το μοντέλο
δεν επαληθεύεται. Η διεργασία είναι **ζωντανή** και το `/health` απαντά `200`
— σκόπιμα, γιατί από αυτή τη διεργασία περνά η διόρθωση.

```bash
curl -s "$BASE_URL/health/ready" | jq '.error.settings.problems'
metric triage_settings_ready            # 0 = UNCONFIGURED, 1 = εντάξει
metric triage_settings_problems         # ανά code
```

| `code` | Τι σημαίνει | Ενέργεια |
|---|---|---|
| `MISSING_SETTING` | Η ρύθμιση δεν έχει τιμή ούτε στη βάση ούτε στο `apps/api/.env`. | Όρισέ την από το `$UI_URL/settings` — σενάριο 0. |
| `DISPOSITION_TARGET_MISSING` | Μια έκβαση (`Review`/`Ticketed`/`Skipped`) έχει disposition που ζητά φάκελο ή ετικέτα (`move`/`label`/`both`, D24) και η αντίστοιχη ρύθμιση είναι κενή. Ελέγχεται **πριν** το `FOLDER_NOT_FOUND` — χωρίς προορισμό δεν έχει νόημα να ρωτηθεί το Zoho αν υπάρχει. | Ρύθμισε το `ZOHO_MAIL_*_FOLDER_ID` (αν `move`/`both`) ή το `ZOHO_MAIL_*_LABEL_ID` (αν `label`/`both`) από το `$UI_URL/settings`. |
| `FOLDER_NOT_FOUND` | Το folder id δεν υπάρχει στον λογαριασμό, ή το Zoho δεν απάντησε. Ελέγχονται μόνο οι φάκελοι που χρησιμοποιεί το ενεργό disposition (D24) — ένα ρυθμισμένο folder id σε `label` δεν κρατά το gate κλειστό. | Διάλεξε φάκελο από τη λίστα στο `$UI_URL/settings`· αν λείπει ο φάκελος, `pnpm zoho:discover --create-folders` (D15). |
| `MODEL_UNSUPPORTED` | Το μοντέλο δεν δηλώνει `structured_outputs`, ή το OpenRouter δεν απάντησε. | Σενάριο 9 (αλλαγή μοντέλου). |

Όσο κρατά: ο poller **δεν σαρώνει** (μία γραμμή `warn` ανά μετάβαση, όχι ανά
κύκλο) και ο worker **αναβάλλει** τα jobs με καθυστέρηση 30'' αντί να τα
αποτύχει — καμία προσπάθεια δεν καταναλώνεται, τίποτα δεν χάνεται. Το gate
αίρεται **μόνο του** μέσα σε 30'' από τη διόρθωση, χωρίς restart.

---

## 2. Η ουρά μεγαλώνει

### Συμπτώματα

```bash
metric triage_queue_depth              # ανεβαίνει σταθερά, δεν επιστρέφει στο 0
```

Το `triage_queue_depth` = `wait + active + delayed`, διαβασμένο **live** από
το Redis τη στιγμή του scrape.

### Διάγνωση — βήμα προς βήμα

**α) Ανάλυση του βάθους ανά κατάσταση.** Άλλο πράγμα «πολλά σε αναμονή» και
άλλο «πολλά σε delayed λόγω backoff»:

```bash
r EVAL "return {
  redis.call('LLEN','bull:triage:wait'),
  redis.call('LLEN','bull:triage:active'),
  redis.call('ZCARD','bull:triage:delayed'),
  redis.call('ZCARD','bull:triage:failed')
}" 0
# σειρά: wait, active, delayed, failed
```

- **`delayed` μεγάλο** → τα jobs κάνουν retry με exponential backoff. Αιτία
  ανάντη: 429 από Zoho (σενάριο 6) ή αποτυχίες LLM (σενάριο 4).
- **`wait` μεγάλο, `active` = `QUEUE_CONCURRENCY`** → ο worker δουλεύει στο
  φουλ αλλά δεν προλαβαίνει. Πρόβλημα throughput.
- **`wait` μεγάλο, `active` = 0** → ο worker δεν δουλεύει. Σενάριο 1.
- **`failed` μεγάλο** → σενάριο 4 ή 6. Τα failed jobs **δεν διαγράφονται ποτέ**
  (`removeOnFail: false`), οπότε ο αριθμός είναι σωρευτικός από την αρχή.

**β) Πού χάνεται ο χρόνος.** Το κυρίαρχο κόστος ανά μήνυμα είναι το LLM:

```bash
metric 'triage_llm_latency_ms_bucket' | tail -12
metric 'triage_llm_latency_ms_sum'
metric 'triage_llm_latency_ms_count'
# μέση διάρκεια σε ms = sum / count
```

Αν η μέση διάρκεια πλησιάζει το `OPENROUTER_TIMEOUT_MS` (default 30000), το
μοντέλο είναι ο περιοριστικός παράγοντας.

**γ) Προλαβαίνει ο poller;** Ένας κύκλος που ξεπερνά το
`POLL_INTERVAL_SECONDS` σημαίνει ότι δεν προλαβαίνει τον ρυθμό των εισερχομένων:

```bash
metric 'triage_poll_cycle_ms_bucket' | tail -12
r GET poller:watermark                 # πόσο πίσω είναι;
```

### Ενέργεια

**Αν το bottleneck είναι ο worker** — ανέβασε το `QUEUE_CONCURRENCY` (default
`3`) και κάνε restart. Ανέβαινε **σταδιακά** (3 → 5 → 8) και παρακολούθησε το
`triage_failures_total` και τα 429: το concurrency είναι ταυτόχρονα ο βασικός
μοχλός throughput **και** ο βασικός τρόπος να φας rate limit από Zoho και
OpenRouter (κάθε μήνυμα κάνει τουλάχιστον 2 κλήσεις Mail + 1 κλήση LLM + 1–2
κλήσεις Desk).

**Αν το bottleneck είναι το LLM** — δοκίμασε γρηγορότερο μοντέλο (σενάριο 9) ή
κατέβασε το `MAX_CONTENT_CHARS` (default `6000`): λιγότερο κείμενο, λιγότερα
input tokens, μικρότερη latency. Πρόσεχε ότι κόβοντας κείμενο ρίχνεις και την
ποιότητα της ταξινόμησης — παρακολούθησε το `confidenceDistribution` του
shadow report.

**Αν το bottleneck είναι ο poller** — ανέβασε το `POLL_PAGE_SIZE` (default
`50`) και το `POLL_MAX_PAGES` (default `20`), ή κατέβασε το
`POLL_INTERVAL_SECONDS`. Το `POLL_PAGE_SIZE` είναι page size, **όχι hard cap**
(D8) — ο poller κάνει paging μέχρι το watermark.

**Επείγουσα ανακούφιση** — σταμάτα την είσοδο χωρίς να σταματήσεις την
επεξεργασία:

```bash
POLLER_ENABLED=false   # στο apps/api/.env, μετά restart
```

Ο worker συνεχίζει να αδειάζει την ουρά, ο reaper δουλεύει, τα endpoints
απαντούν. Κανένα email δεν χάνεται: το watermark μένει εκεί που ήταν και ο
poller συνεχίζει από εκεί όταν ξαναανάψει.

---

## 3. Το circuit breaker είναι ανοιχτό

### Συμπτώματα

```bash
metric triage_circuit_breaker_open     # → triage_circuit_breaker_open 1
```

Παράλληλα, στο shadow report ανεβαίνει το `byDecisionPath.FALLBACK` και το
`totals.NEEDS_REVIEW`.

### Τι σημαίνει

Το breaker προστατεύει το OpenRouter από καταιγισμό όταν είναι ήδη γνωστά
πεσμένο. Κατάσταση: **κλειστό → (N συνεχόμενες αποτυχίες) → ανοιχτό →
(cooldown) → half-open**.

- `N` = `LLM_CIRCUIT_BREAKER_FAILURES` (default `5`).
- cooldown = `LLM_CIRCUIT_BREAKER_COOLDOWN_MS` (default `600000` = **10 λεπτά**).
- Στο half-open επιτρέπεται **μία** δοκιμαστική κλήση. Ο μετρητής αποτυχιών
  **δεν μηδενίζεται από τον χρόνο**, μόνο από επιτυχία: μία αποτυχία μετά το
  cooldown ξανανοίγει αμέσως το κύκλωμα.

**Όσο είναι ανοιχτό, κανένα email δεν χάνεται.** Κάθε μήνυμα που θα πήγαινε
στο LLM παίρνει `NEEDS_REVIEW` με λόγο `LLM_UNAVAILABLE`, γράφεται στη Mongo
και μετακινείται στον φάκελο **Review**. Είναι όλα εκεί, περιμένουν άνθρωπο.

### Κλείνει μόνο του;

**Ναι.** Μετά το cooldown, η πρώτη επιτυχημένη κλήση το κλείνει και μηδενίζει
τον μετρητή. Δεν χρειάζεται καμία χειροκίνητη ενέργεια — και δεν υπάρχει
endpoint reset (η κατάσταση ζει στη μνήμη του `LlmClassifierService`).
Restart του process το μηδενίζει επίσης.

### Ενέργεια — βρες *γιατί* άνοιξε

```bash
# 1. Ζει το OpenRouter και ισχύει το key;
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $(grep '^OPENROUTER_API_KEY=' "$ENV_FILE" | cut -d= -f2-)" \
  https://openrouter.ai/api/v1/models          # → 200

# 2. Υπάρχει ακόμη το μοντέλο;
MODEL="$(grep '^OPENROUTER_MODEL=' "$ENV_FILE" | cut -d= -f2-)"
curl -s https://openrouter.ai/api/v1/models \
  | jq --arg m "$MODEL" '.data[] | select(.id==$m) | {id, supported_parameters}'

# 3. Πόσες κλήσεις κατέγραψαν αποτυχία στο στάδιο llm;
metric 'triage_failures_total'

# 4. Τι λέει το audit για τις τελευταίες κλήσεις;
m 'db.classification_audit.find({}, {zohoMessageId:1, model:1, latencyMs:1, rawResponse:1, parsedResult:1, createdAt:1}).sort({createdAt:-1}).limit(5).toArray()'
```

- **`rawResponse` κενό και `latencyMs` ≈ `OPENROUTER_TIMEOUT_MS`** → timeouts.
  Ανέβασε το `OPENROUTER_TIMEOUT_MS` ή άλλαξε μοντέλο (σενάριο 9).
- **Το μοντέλο δεν βρίσκεται πια στη λίστα** → αποσύρθηκε. Σενάριο 9.
- **`parsedResult: null` με γεμάτο `rawResponse`** → δεν είναι πρόβλημα
  διαθεσιμότητας, είναι schema-miss. **Σενάριο 4.**

Μετά τη διόρθωση, το πρώτο μήνυμα που θα φτάσει μετά το cooldown θα κλείσει το
κύκλωμα. Επιβεβαίωση:

```bash
metric triage_circuit_breaker_open     # → 0
```

Τα μηνύματα που πήγαν σε `NEEDS_REVIEW` **δεν ξαναμπαίνουν αυτόματα** στην
pipeline — είναι στον φάκελο Review και τα αναλαμβάνει άνθρωπος. Αυτό είναι
σκόπιμο: επανεπεξεργασία θα σήμαινε ότι ένα μήνυμα μπορεί να γίνει ticket αφού
ο agent το έχει ήδη δει.

---

## 4. Όλα πάνε σε `NEEDS_REVIEW`

### Συμπτώματα

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/admin/shadow-report" \
  | jq '{totals, byDecisionPath}'
```

`totals.NEEDS_REVIEW` κοντά στο σύνολο, `byDecisionPath.FALLBACK` υψηλό.

### Πρώτος ύποπτος: το μοντέλο δεν υποστηρίζει `structured_outputs`

Ζητάμε `response_format: {type:'json_schema', strict:true}`. Μοντέλα που δεν
το υποστηρίζουν **το αγνοούν σιωπηλά** — επιστρέφουν ελεύθερο κείμενο, το zod
validation αποτυγχάνει, και κάθε email καταλήγει σε `NEEDS_REVIEW` (D10).
Τίποτα δεν χάνεται, αλλά τίποτα δεν αυτοματοποιείται κιόλας.

### Επιβεβαίωση από το audit collection

Η υπογραφή είναι μοναδική: **γεμάτο `rawResponse`, `parsedResult: null`.**
Το μοντέλο απάντησε — απλώς όχι στο σχήμα που ζητήσαμε.

```bash
# Πόσα schema-misses συνολικά;
m 'db.classification_audit.countDocuments({ parsedResult: null, rawResponse: { $ne: "" } })'

# Πόσα από όλα; (αν το ποσοστό είναι ~100%, είναι αυτό)
m 'db.classification_audit.countDocuments({})'

# Δες τι πραγματικά γύρισε το μοντέλο
m 'db.classification_audit.find({ parsedResult: null, rawResponse: { $ne: "" } }, { model: 1, rawResponse: 1, promptVersion: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(3).toArray()'
```

Αν το `rawResponse` είναι πρόζα ή JSON μέσα σε ```` ```json ```` fences αντί
για σκέτο αντικείμενο → **επιβεβαιωμένο**.

### Διασταύρωση με το OpenRouter

```bash
MODEL="$(grep '^OPENROUTER_MODEL=' "$ENV_FILE" | cut -d= -f2-)"
curl -s https://openrouter.ai/api/v1/models \
  | jq --arg m "$MODEL" '.data[] | select(.id==$m) | .supported_parameters'
```

Αν το `structured_outputs` **δεν** είναι στη λίστα → αυτό είναι.

> Πώς έφτασε ποτέ σε αυτή την κατάσταση, αφού υπάρχει έλεγχος μοντέλου;
> Ο έλεγχος τρέχει από το D18 στο **readiness**, όχι στο boot: αν αποτύχει, το
> `/health/ready` γυρίζει `503` και ο worker αναβάλλει τα jobs — δεν τα
> επεξεργάζεται με λάθος μοντέλο. Άρα οι τρόποι είναι δύο: (α) το
> `OPENROUTER_VERIFY_MODEL_ON_BOOT` είναι `false`, (β) το μοντέλο άλλαξε
> συμπεριφορά χωρίς να αλλάξει η δήλωσή του στο `/models`.
> Πρώτη κίνηση: `curl -s localhost:3000/health/ready | jq .` — αν φταίει το
> μοντέλο, θα δεις `MODEL_UNSUPPORTED` με το slug μέσα.

### Ενέργεια

Άλλαξε μοντέλο — **σενάριο 9**.

### Αν δεν είναι αυτό

Άλλες αιτίες, με τη δική τους υπογραφή στο audit και στο report:

| Υπογραφή | Λόγος | Ενέργεια |
|---|---|---|
| `rawResponse: ""`, `model: ""` | Η κλήση δεν έγινε ποτέ — ανοιχτό circuit breaker | Σενάριο 3 |
| `rawResponse: ""`, `latencyMs` ≈ timeout | Timeout του OpenRouter | Ανέβασε `OPENROUTER_TIMEOUT_MS`, ή σενάριο 9 |
| `byDecisionPath.LLM` **υψηλό** (όχι `FALLBACK`), χαμηλά confidence | Το μοντέλο δουλεύει και **διστάζει** | Δες παρακάτω |

Το `LOW_CONFIDENCE` μετράει ως `LLM`, **όχι** ως `FALLBACK`, ακριβώς για να
ξεχωρίζει το «το LLM δεν δούλεψε» από το «το LLM δούλεψε και δίστασε» — δύο
καταστάσεις με εντελώς διαφορετική ενέργεια.

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/admin/shadow-report" \
  | jq '.confidenceDistribution, .lowestConfidence[0:10]'
```

Αν η κατανομή είναι συγκεντρωμένη λίγο κάτω από τα thresholds **και** οι
αποφάσεις στο `lowestConfidence` φαίνονται σωστές με το μάτι, κατέβασε
προσεκτικά το `LLM_SUPPORT_CONFIDENCE_THRESHOLD` (default `0.75`). Το
`LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD` (default `0.85`) είναι ψηλότερο
**επίτηδες** — η απόρριψη είναι το ακριβό λάθος. Μην το κατεβάσεις κάτω από το
πρώτο.

---

## 5. Zoho 401 σε βρόχο

### Συμπτώματα

Επαναλαμβανόμενα `ZohoApiError` με `status: 401` στα logs, για το ίδιο service
(`MAIL` ή `DESK`). Το `triage_failures_total{stage="fetchContent"}` ή
`{stage="act"}` ανεβαίνει.

### Πώς λειτουργεί κανονικά

Στο πρώτο 401 ο HTTP client **ακυρώνει** το access token, ζητά φρέσκο και
ξαναδοκιμάζει **μία φορά** (`MAX_AUTH_RETRIES = 1`). Δεύτερο συνεχόμενο 401 με
φρέσκο token **δεν είναι πρόβλημα token** — είναι λάθος scope, λάθος `orgId`,
ή ανακληθείς λογαριασμός — και η επανάληψη θα ήταν ατέρμονος βρόχος.

### Διάγνωση

```bash
# α) Δουλεύει ακόμη το refresh token; (η ίδια κλήση που κάνει το app)
pnpm zoho:discover
```

- Σφάλμα `invalid_code` → στο `apps/api/.env` έχει μπει **authorization code** αντί για
  refresh token. Ίδια μορφή (`1000.xxx.yyy`), αλλά το code είναι μιας χρήσης
  και λήγει σε λεπτά. Πήγαινε στο «Έκδοση νέου» παρακάτω.
- Σφάλμα `invalid_client` → λάθος `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET`.
- Το refresh περνά αλλά οι κλήσεις σκάνε με 403 → **λείπει scope** ή το token
  δεν έχει πρόσβαση στο συγκεκριμένο org (D14: το production org `660405058`
  απαντά 403 με το τρέχον token· χτίζουμε στο demo `919565358`).

```bash
# β) Ποια είναι η κατάσταση των αποθηκευμένων access tokens;
m 'db.oauth_tokens.find({}, { service: 1, expiresAt: 1, updatedAt: 1 }).toArray()'
```

Δύο εγγραφές, μία ανά service (D2). Το `accessToken` είναι κρυπτογραφημένο
(AES-256-GCM) και δεν διαβάζεται από εδώ — σκόπιμα.

Αν το `TOKEN_ENCRYPTION_KEY` άλλαξε μετά την αποθήκευση, η αποκρυπτογράφηση
αποτυγχάνει. Λύση: σβήσε τις εγγραφές και άφησε το app να τις ξαναφτιάξει.

```bash
# γ) Εξαναγκασμός φρέσκου refresh (ακίνδυνο — μόνο τα access tokens σβήνουν)
m 'db.oauth_tokens.deleteMany({})'
```

Τα **refresh** tokens ζουν στο `apps/api/.env`, όχι στη Mongo — δεν χάνεται τίποτα.

### Έκδοση νέου refresh token

Ανακαλείται μόνο το service που έχει πρόβλημα· το άλλο μένει ανέπαφο (αυτός
είναι όλος ο λόγος που έχουμε δύο, D2):

1. [Zoho API Console](https://api-console.zoho.com/) → ο **ίδιος** Self Client.
2. **Generate Code** με τα scopes του service που έσπασε:

   **MAIL**
   ```
   ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.folders.CREATE,ZohoMail.messages.READ,ZohoMail.messages.UPDATE
   ```

   **DESK**
   ```
   Desk.basic.READ,Desk.search.READ,Desk.tickets.READ,Desk.tickets.CREATE,Desk.tickets.UPDATE,Desk.contacts.READ,Desk.contacts.CREATE
   ```

3. **Αμέσως** (το code λήγει σε λίγα λεπτά):

   ```bash
   pnpm zoho:discover --exchange-code <code> --service MAIL   # ή DESK
   ```

4. Βάλε το refresh token που τυπώθηκε στο `ZOHO_MAIL_REFRESH_TOKEN` ή
   `ZOHO_DESK_REFRESH_TOKEN`, σβήσε τα cached access tokens και κάνε restart:

   ```bash
   m 'db.oauth_tokens.deleteMany({})'
   # restart του process
   curl -s "$BASE_URL/health" | jq '.status'
   pnpm zoho:discover                    # τελική επιβεβαίωση: περνά και για τα δύο services
   ```

### Ειδική περίπτωση: `GET /admin/discovery/mail/labels` απαντά `502`

**Αυτό δεν είναι ο βρόχος 401 παραπάνω — μην ξοδέψεις χρόνο εκεί.** Το
`/admin/discovery/mail/labels` (και το τμήμα «Labels» του `pnpm zoho:discover`)
χτυπά `GET /api/accounts/{id}/labels`, που χρειάζεται το scope
`ZohoMail.tags.READ` στο Mail refresh token. Χωρίς αυτό απαντά με `401
INVALID_OAUTHSCOPE` — **σταθερά**, όχι διαλείπον — και το admin API το
μεταφράζει σε `502` με το μήνυμα «Το Zoho Mail δεν απάντησε» (ίδιο pattern με
κάθε άλλη αποτυχία discovery). Με ένα token που **έχει** το scope, αυτό δεν
συμβαίνει — ζωντανά επιβεβαιωμένο (2026-07-30, λογαριασμός
`thomas@pointer.gr`, 14 ετικέτες, D24).

Πώς ξεχωρίζεις τα δύο: το βρόχο του παραπάνω σεναρίου τον βλέπεις σε **κάθε**
κλήση Mail (fetchContent, act stage, κ.λπ.)· το `INVALID_OAUTHSCOPE` των
ετικετών εμφανίζεται **μόνο** σε αυτό το ένα endpoint — όλα τα υπόλοιπα
(φάκελοι, μηνύματα, εφαρμογή ετικέτας) συνεχίζουν να δουλεύουν κανονικά με το
ίδιο token.

Τι σημαίνει και τι δεν σημαίνει:

- **Η εφαρμογή ετικέτας δεν επηρεάζεται.** Το `PUT /updatemessage` σε mode
  `applyLabel` δουλεύει με το υπάρχον `ZohoMail.messages.UPDATE` (ζωντανά
  επιβεβαιωμένο, D24) — μόνο η **λίστα** ετικετών χρειάζεται το επιπλέον scope.
- **Δεν κλείνει το readiness gate.** Το D24 δεν προσθέτει έλεγχο «η ετικέτα
  υπάρχει στον λογαριασμό» (T50, ρητό «Μην κάνεις») — ακριβώς επειδή δεν θα
  περνούσε ποτέ με token χωρίς το scope. Λείπον `*_LABEL_ID` όταν χρειάζεται
  δίνει `DISPOSITION_TARGET_MISSING`, όχι σχέση με το `502`.
- **Διόρθωση**: νέο *Generate Code* για Mail με το scope
  `ZohoMail.tags.READ` προστιθέμενο στη λίστα του βήματος 2 παραπάνω —
  ζωντανά επιβεβαιωμένο, όχι πια εικασία από την τεκμηρίωση (δες D15 για το
  γενικό γιατί δεν εμπιστευόμαστε τυφλά την τεκμηρίωση του Zoho), μετά η ίδια
  ανταλλαγή:

  ```bash
  pnpm zoho:discover --exchange-code <code> --service MAIL
  ```

  Μέχρι τότε: βρες το `labelId` με το μάτι στο Zoho Mail και βάλ' το απευθείας
  στο `ZOHO_MAIL_*_LABEL_ID` — η εφαρμογή δουλεύει, μόνο η ανακάλυψη όχι.

---

## 6. Zoho 429

### Συμπτώματα

`ZohoApiError` με `status: 429`. Το `bull:triage:delayed` μεγαλώνει, το βάθος
της ουράς ανεβαίνει προσωρινά.

### Τι είναι φυσιολογικό

Το 429 **αντιμετωπίζεται, δεν είναι σφάλμα**. Ο HTTP client των Zoho clients:

- Θεωρεί παροδικά **μόνο** τα `429` και `5xx`. Κάθε άλλο 4xx δεν
  ξαναδοκιμάζεται ποτέ.
- Κάνει έως **5 συνολικές** HTTP κλήσεις ανά λογικό αίτημα
  (`DEFAULT_RETRY_POLICY.maxAttempts`) — το όριο είναι συνολικό, ώστε ένα
  μπέρδεμα 401/429/503 να μην μπορεί να το ξεπεράσει.
- Exponential backoff **με jitter**: βάση `200 ms`, πλαφόν `30 s`. Το jitter
  υπάρχει ώστε workers που έφαγαν 429 την ίδια στιγμή να μην ξαναχτυπήσουν
  όλοι μαζί.
- Τιμά το header `Retry-After` όταν το Zoho το στέλνει, **περιορισμένο στο
  πλαφόν** — ένα `Retry-After: 3600` δεν παγώνει τον worker για μία ώρα.
- Επαναλαμβάνει μόνο idempotent μεθόδους αυτόματα (`GET`, `PUT`, `DELETE`).

**Φυσιολογικό:** σποραδικά 429 σε ώρες αιχμής, που απορροφώνται από το backoff
χωρίς αύξηση στο `triage_failures_total`. Το κόστος είναι λίγα δευτερόλεπτα
καθυστέρηση ανά μήνυμα.

**Δεν είναι φυσιολογικό:** συνεχής ροή 429 που εξαντλεί και τις 5 προσπάθειες.
Τότε το job αποτυγχάνει και ξαναμπαίνει με το backoff του BullMQ (5
προσπάθειες, βάση `5 s`, jitter 20%).

### Διάγνωση

```bash
# Πόσα jobs κάθονται σε delayed (backoff) σε σχέση με τα ενεργά;
r EVAL "return { redis.call('ZCARD','bull:triage:delayed'), redis.call('LLEN','bull:triage:active'), redis.call('ZCARD','bull:triage:failed') }" 0

# Ανεβαίνει το failures ανά στάδιο;
metric 'triage_failures_total'
```

Αν το `delayed` είναι σταθερά μεγάλο και το `failed` ανεβαίνει, ο ρυθμός μας
ξεπερνά το rate limit του Zoho.

### Ενέργεια

**Κατέβασε το `QUEUE_CONCURRENCY`** (default `3`). Είναι ο άμεσος μοχλός: κάθε
μήνυμα κάνει τουλάχιστον δύο κλήσεις Mail (`/content` + `/originalmessage`,
D7) και μία έως δύο Desk. Με concurrency 8 τρέχουν ταυτόχρονα ~24 κλήσεις.

**Κατέβασε τη συχνότητα του poller** — ανέβασε το `POLL_INTERVAL_SECONDS`
(default `90`). Λιγότεροι κύκλοι, λιγότερες κλήσεις `messages/view`.

**Μην** ανεβάσεις το `maxAttempts` — θα πολλαπλασιάσει τις κλήσεις προς ένα
API που ήδη μας λέει «σταμάτα».

Τα jobs στο `delayed` **θα εκτελεστούν**· δεν χάνεται τίποτα, απλώς αργεί.

---

## 7. Μηνύματα κολλημένα σε `CLAIMED`

### Συμπτώματα

Στο shadow report το `totals.OTHER` είναι μη μηδενικό (το `OTHER` καλύπτει
`CLAIMED` και `CLASSIFIED` — ενδιάμεσες καταστάσεις, όχι τελική απόφαση):

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/admin/shadow-report" | jq '.totals.OTHER'
```

### Τι είναι το `CLAIMED` και γιατί υπάρχει ο reaper

Ο poller κάνει **claim πριν το enqueue** (D9): γράφει `insertOne` με status
`CLAIMED` και μετά βάζει το job στην ουρά. Το unique index στο `zohoMessageId`
κάνει το claim idempotent. Αν το process πέσει **ανάμεσα** στα δύο, το μήνυμα
θα έμενε `CLAIMED` για πάντα → σιωπηλά χαμένο αίτημα.

Ο **claim reaper** κλείνει αυτό το κενό: τρέχει **κάθε 5 λεπτά** και ξανα-ενθέτει
ό,τι είναι `CLAIMED` πάνω από `CLAIM_REAPER_STALE_MINUTES` (default `15`), σε
παρτίδες των 100. Πάνω από `CLAIM_REAPER_MAX_ATTEMPTS` ανακτήσεις (default `5`)
το μήνυμα γίνεται `FAILED` αντί για ατέρμονο retry.

### Πότε **δεν** ανησυχείς

Μηνύματα `CLAIMED` **νεότερα** από 15 λεπτά είναι απλώς υπό επεξεργασία:

```bash
m 'db.processed_messages.countDocuments({ status: "CLAIMED", updatedAt: { $gte: new Date(Date.now() - 15*60*1000) } })'
```

### Πότε ανησυχείς

```bash
# Stale claims — θα έπρεπε να είναι 0 ή να μειώνονται σε κάθε τρέξιμο του reaper
m 'db.processed_messages.find({ status: "CLAIMED", updatedAt: { $lt: new Date(Date.now() - 15*60*1000) } }, { zohoMessageId: 1, attempts: 1, updatedAt: 1, lastError: 1 }).limit(20).toArray()'

# Πλήθος τους
m 'db.processed_messages.countDocuments({ status: "CLAIMED", updatedAt: { $lt: new Date(Date.now() - 15*60*1000) } })'

# Μηνύματα που εξάντλησαν τις ανακτήσεις
m 'db.processed_messages.find({ status: "FAILED" }, { zohoMessageId: 1, attempts: 1, lastError: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(20).toArray()'
```

**Το ίδιο σύνολο stale claims παραμένει μετά από 5+ λεπτά** → ο reaper δεν
τρέχει ή σκάει. Ο reaper είναι `@Cron` μέσα στο `IngestionModule` και τρέχει
**ανεξάρτητα από το `POLLER_ENABLED`** — σκόπιμα, ώστε να μη σταματά ποτέ το
δίχτυ ασφαλείας. Έλεγξε ότι το process ζει και ότι το Redis απαντά (σενάριο 1):

```bash
curl -s "$BASE_URL/health/ready" | jq
```

**Το πλήθος μεγαλώνει συνεχώς** → ο worker δεν προλαβαίνει ή έχει πέσει. Το
`attempts` ανεβαίνει σε κάθε ανάκτηση:

```bash
m 'db.processed_messages.aggregate([{ $match: { status: "CLAIMED" } }, { $group: { _id: "$attempts", n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()'
```

Πολλά μηνύματα με `attempts` ≥ 3 σημαίνει ότι κάτι τα σκοτώνει επανειλημμένα.
Σενάρια 2, 5 ή 6.

### Χειροκίνητη ανάκτηση ενός μηνύματος

Δεν χρειάζεται σχεδόν ποτέ — ο reaper το κάνει μόνος. Αν πρέπει (π.χ. μήνυμα
που έγινε `FAILED` και θέλεις να ξαναδοκιμάσεις μετά τη διόρθωση), γύρνα το σε
`CLAIMED` με μηδενισμένο μετρητή και άφησε τον reaper να το πιάσει στον
επόμενο κύκλο:

```bash
m 'db.processed_messages.updateOne({ zohoMessageId: "<ID>" }, { $set: { status: "CLAIMED", attempts: 0, lastError: null, updatedAt: new Date(Date.now() - 20*60*1000) } })'
```

Το `updatedAt` στο παρελθόν είναι που το κάνει αμέσως «stale» για τον reaper.

---

## 8. Πώς κλείνεις το shadow mode

### Τα τρία σκαλιά — και με ποια σειρά τα ανεβαίνεις

Το κλείσιμο του shadow mode δεν είναι ένας διακόπτης, είναι **δύο** (D29):

| `SHADOW_MODE` | `DESK_WRITES_ENABLED` | Πώς λέγεται | Τι αγγίζει έξω |
|:--:|:--:|---|---|
| `true` | αδιάφορο | **Παρατήρηση** | Τίποτα |
| `false` | `false` | **Διαλογή στο Mail** | Ετικέτες, φάκελοι, κανόνες τακτοποίησης — **κανένα ticket** |
| `false` | `true` | **Πλήρης λειτουργία** | Και tickets |

Η σειρά της σταδιακής έναρξης, με τα κριτήρια κάθε βήματος:

1. **Τα τμήματα πρώτα.** Ρύθμισε την αντιστοίχιση τμημάτων (D20) **πριν**
   ανοίξεις οτιδήποτε: είναι η μόνη ρύθμιση που ελέγχεται ολόκληρη ήδη από το
   δεύτερο σκαλί — η αναζήτηση τμήματος τρέχει πριν κοπούν οι εγγραφές, οπότε
   λάθος ρύθμιση εμφανίζεται εκεί ως `NEEDS_REVIEW` αντί να περιμένει την
   πρώτη μέρα σε production.
2. **`shadowMode: false` και `deskWritesEnabled: false`, στην ίδια κίνηση.**
   Ποτέ μόνο το πρώτο. Από εδώ και πέρα τα αληθινά email σημαίνονται,
   μετακινούνται και τακτοποιούνται από τους κανόνες — χωρίς να παραχθεί ούτε
   ένα ticket.
3. **Επικύρωση των ετικετών στο inbox.** Δούλεψε μερικές μέρες σε αυτό το
   σκαλί και **κοίτα το inbox σου με το μάτι**: ποια email πήραν ποια ετικέτα,
   τι κατέληξε στο `Review`, τι έφυγε στο `Skipped`, ποιος κανόνας
   τακτοποίησης έπιασε τι. Αυτό είναι το βήμα που το `shadow-report` δεν
   μπορεί να αντικαταστήσει.
4. **`deskWritesEnabled: true`.** Μόνο όταν η διαλογή στο inbox σου φαίνεται
   σωστή. Από εδώ αρχίζουν τα tickets — δες «Το κλείσιμο» πιο κάτω για τον
   ρυθμό της πρώτης ώρας.

Στο δεύτερο σκαλί τα μηνύματα γράφονται κανονικά ως `TICKETED`, με
`deskTicketId: null` και `deskWritesEnabled: false`. Το Triage Explorer τα
δείχνει με δικό τους badge· ένα κενό `deskTicketId` **δεν** σημαίνει αποτυχία
του Desk:

```bash
m 'db.processed_messages.find({ status: "TICKETED", deskWritesEnabled: false }, { zohoMessageId: 1, decisionPath: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(10).toArray()'
```

**Τι δεν επικυρώνει το δεύτερο σκαλί** (εγγενώς, όχι bug): το μονοπάτι
`APPEND_TO_TICKET` — χωρίς ticket δεν γράφεται `thread_ticket_map`, οπότε κάθε
απάντηση σε νήμα φαίνεται ως νέο `CREATE_TICKET` — και η **επιλογή** τμήματος,
που δεν αποτυπώνεται σε ετικέτα· τη διαβάζεις από το `classification_audit` και
τη λεπτομέρεια του μηνύματος στο UI.

Και οι δύο ρυθμίσεις αλλάζουν από το UI (ομάδα «Επεξεργασία») **χωρίς
restart** — μέσα σε 30'' το TTL cache τις διαδίδει (D17). Οι εντολές πιο κάτω
δείχνουν τη διαδρομή του `.env`, που χρειάζεται restart.

### Τι ελέγχεις στο report **πρώτα**

Μη βγεις από shadow mode πριν περάσει αρκετός όγκος (τουλάχιστον μερικές
εκατοντάδες μηνύματα, ιδανικά μία πλήρης εβδομάδα με τους κύκλους αιχμής).

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$BASE_URL/admin/shadow-report?from=2026-07-20T00:00:00Z&to=2026-07-27T00:00:00Z" \
  | jq '{totals, byDecisionPath, confidenceDistribution}'
```

Λίστα ελέγχου, με σειρά σοβαρότητας:

1. **`byDecisionPath.FALLBACK` ≈ 0.** Οτιδήποτε άλλο σημαίνει ότι το LLM δεν
   δουλεύει αξιόπιστα. Σενάρια 3 και 4. **Blocker.**
2. **`totals.OTHER` = 0.** Κολλημένα `CLAIMED`. Σενάριο 7. **Blocker.**
3. **`totals.FAILED` = 0.** Μηνύματα που εξάντλησαν τα retries. **Blocker.**
4. **`lowestConfidence`: διάβασε και τα 20 με το μάτι.** Είναι οι χειρότερες
   αποφάσεις του συστήματος. Αν αυτές είναι αποδεκτές, οι υπόλοιπες είναι
   καλύτερες:

   ```bash
   curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/admin/shadow-report" \
     | jq -r '.lowestConfidence[] | "\(.confidence)  \(.decision)  \(.subject)"'
   ```

5. **Δειγματοληπτικός έλεγχος των `SKIP`** — εδώ κρύβεται το ακριβό λάθος.
   Κάθε `SKIP` που ήταν πραγματικό αίτημα πελάτη είναι χαμένος πελάτης:

   ```bash
   m 'db.processed_messages.find({ status: "SKIPPED" }, { zohoMessageId: 1, fromAddress: 1, subject: 1, decisionPath: 1 }).sort({ receivedTime: -1 }).limit(30).toArray()'
   ```

   Τα `decisionPath: "RULE"` είναι deterministic (auto-reply, drop sender,
   blocked domain) — χαμηλό ρίσκο. Τα `decisionPath: "LLM"` είναι κρίση του
   μοντέλου — **αυτά διαβάζεις προσεκτικά**.

6. **Οι φάκελοι υπάρχουν.** Χωρίς `Review`/`Ticketed`/`Skipped` τα emails δεν
   μετακινούνται και ο άνθρωπος δεν βλέπει τίποτα:

   ```bash
   pnpm zoho:discover --folder review
   pnpm zoho:discover --folder ticketed
   pnpm zoho:discover --folder skipped
   ```

   Η αντιστοίχιση status (Mongo) ↔ φάκελος (Zoho Mail) είναι ένα προς ένα
   (D16) — χρήσιμη σε κάθε διάγνωση:

   | status στη Mongo | φάκελος |
   |---|---|
   | `TICKETED` | `/Ticketed` |
   | `SKIPPED` | `/Skipped` |
   | `NEEDS_REVIEW` | `/Review` |

7. **Το Desk org είναι το σωστό.** Σήμερα χτίζουμε στο **demo** (D14). Πριν
   πας σε production, κάνε `--diff` των δύο snapshots:

   ```bash
   node scripts/zoho-discover.mjs --diff .zoho-discovery/<demo>.json .zoho-discovery/<prod>.json
   ```

### Το κλείσιμο

```bash
# 1. Κράτα ένα snapshot της τελευταίας εβδομάδας shadow (για σύγκριση μετά)
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$BASE_URL/admin/shadow-report?from=<ISO>&to=<ISO>" > /tmp/shadow-baseline.json

# 2. SHADOW_MODE=false, DESK_WRITES_ENABLED=false στο apps/api/.env
#    (σκαλί 2 — διαλογή στο Mail. Μερικές μέρες εδώ, δες πιο πάνω.)

# 3. Restart

# 4. Επιβεβαίωση ότι το πρώτο μήνυμα γράφτηκε με shadowMode: false
m 'db.processed_messages.find({ shadowMode: false }, { zohoMessageId: 1, status: 1, deskTicketId: 1, deskWritesEnabled: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(5).toArray()'

# 5. Μόνο αφού επικυρωθούν οι ετικέτες: DESK_WRITES_ENABLED=true + restart
#    (σκαλί 3 — από εδώ βγαίνουν tickets)
m 'db.processed_messages.find({ deskWritesEnabled: true, deskTicketId: { $ne: null } }, { zohoMessageId: 1, status: 1, deskTicketId: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(5).toArray()'
```

**Πρόταση:** ανέβα στο τρίτο σκαλί με `QUEUE_CONCURRENCY=1` και
`POLL_INTERVAL_SECONDS` ψηλό για την πρώτη ώρα. Λιγότερα ticket ανά λεπτό =
περισσότερος χρόνος να το πάρεις πίσω αν κάτι πάει στραβά.

Παρακολούθηση της πρώτης ώρας:

```bash
watch -n 30 "curl -s -H 'Authorization: Bearer $ADMIN_TOKEN' $BASE_URL/metrics | grep -E '^triage_(messages_total|failures_total|circuit_breaker_open)'"
```

### Rollback

Και οι δύο διακόπτες ελέγχονται σε **ένα** σημείο (το `act` stage) και δεν
έχουν καμία persistent κατάσταση. Το rollback είναι μία μεταβλητή — ποια,
εξαρτάται από το πόσο πίσω θέλεις να γυρίσεις:

```bash
# Ένα σκαλί πίσω (σταματούν τα tickets, η διαλογή στο Mail συνεχίζει):
# 1. DESK_WRITES_ENABLED=false στο apps/api/.env
# 2. Restart
m 'db.processed_messages.find({}, { shadowMode: 1, deskWritesEnabled: 1, status: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(3).toArray()'

# Τέρμα πίσω (τίποτα δεν αγγίζεται έξω):
# 1. SHADOW_MODE=true στο apps/api/.env
# 2. Restart
# 3. Επιβεβαίωση
m 'db.processed_messages.find({}, { shadowMode: 1, status: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(3).toArray()'
```

**Τι ΔΕΝ γυρίζει πίσω:** τα ticket που δημιουργήθηκαν στο Desk, τα σχόλια, οι
εγγραφές στο `thread_ticket_map`, και οι μετακινήσεις email. Ό,τι έγινε, έγινε.

Αν χρειάζεται καθάρισμα ενός λάθος thread mapping (ώστε το επόμενο email του
thread να ξαναπεράσει από ταξινόμηση αντί να προσαρτηθεί):

```bash
m 'db.thread_ticket_map.find({}, { zohoThreadId: 1, deskTicketId: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(20).toArray()'
m 'db.thread_ticket_map.deleteOne({ zohoThreadId: "<THREAD_ID>" })'
```

Τα ίδια τα ticket στο Desk πρέπει να κλείσουν/διαγραφούν **χειροκίνητα** από
το Desk UI — το service δεν διαγράφει ποτέ ticket.

---

## 9. Πώς αλλάζεις μοντέλο LLM

### Η μεταβλητή

Μία και μόνη: **`OPENROUTER_MODEL`**. Ακριβές slug από το OpenRouter, όπως
`google/gemma-4-26b-a4b-it:free`. Χρησιμοποιούμε το `openai` SDK με custom
`baseURL` (D10) ακριβώς για να είναι η αλλαγή μοντέλου env var και όχι κώδικας.

### Πριν την αλλαγή: το μοντέλο **πρέπει** να έχει `structured_outputs`

Αυτό δεν είναι σύσταση. Χωρίς αυτό, το `response_format` αγνοείται σιωπηλά και
**κάθε** email καταλήγει σε `NEEDS_REVIEW` (σενάριο 4).

```bash
# Όλα τα μοντέλα με structured_outputs
curl -s https://openrouter.ai/api/v1/models \
  | jq -r '.data[] | select(.supported_parameters // [] | index("structured_outputs")) | .id'

# Μόνο τα δωρεάν
curl -s https://openrouter.ai/api/v1/models \
  | jq -r '.data[] | select(.id | endswith(":free"))
           | select(.supported_parameters // [] | index("structured_outputs")) | .id'
```

Δωρεάν μοντέλα που το υποστήριζαν στις **2026-07-28** (επαληθευμένο με την
παραπάνω εντολή):

```
google/gemma-4-26b-a4b-it:free
nvidia/nemotron-3-super-120b-a12b:free
nvidia/nemotron-nano-9b-v2:free
openai/gpt-oss-20b:free
```

> Ιστορικό: το αρχικό `inclusionai/ling-3.0-flash:free` **δεν** υποστηρίζει
> `structured_outputs` και η εφαρμογή δεν σηκωνόταν καθόλου — ο τότε boot check
> την έριχνε. Από το D18 ο ίδιος έλεγχος δεν ρίχνει τη διεργασία: την κρατά σε
> κατάσταση `UNCONFIGURED`, με το `/health/ready` να λέει ποιο είναι το
> πρόβλημα και την ουρά να μη χάνει τίποτα.

### Ο έλεγχος μοντέλου (readiness, όχι boot)

Με `OPENROUTER_VERIFY_MODEL_ON_BOOT=true` (default), σε κάθε έλεγχο readiness
(με cache 30'') γίνεται `GET /api/v1/models` και ελέγχεται ότι το slug υπάρχει
**και** δηλώνει `structured_outputs`:

| Αποτέλεσμα | Συμπεριφορά |
|---|---|
| Το slug δεν βρέθηκε στη λίστα | `503` — `MODEL_UNSUPPORTED`, «δεν βρέθηκε στη λίστα μοντέλων» |
| Βρέθηκε, χωρίς `structured_outputs` | `503` — `MODEL_UNSUPPORTED`, «δεν υποστηρίζει structured_outputs» |
| Βρέθηκε, με `structured_outputs` | `/health/ready` → `200`, indicator `settings: up` |
| Η κλήση `/models` απέτυχε δικτυακά | `503` — ο έλεγχος δεν ολοκληρώθηκε, άρα δεν θεωρούμαστε ρυθμισμένοι. Ξαναδοκιμάζεται στον επόμενο έλεγχο. |

Όσο το αποτέλεσμα είναι `503`, ο poller δεν σαρώνει και ο worker αναβάλλει τα
jobs (δεν τα αποτυγχάνει): **τίποτα δεν πάει στα σκουπίδια** και το gate
αίρεται μόνο του μόλις διορθωθεί η ρύθμιση — χωρίς restart.

### Η αλλαγή

```bash
# 1. Άλλαξε το OPENROUTER_MODEL στο apps/api/.env
# 2. Restart
# 3. Ψάξε στα logs του boot τη γραμμή επιβεβαίωσης:
#    «Το μοντέλο "…" επιβεβαιώθηκε ότι υποστηρίζει structured outputs.»
```

### Τι παρακολουθείς μετά

Τις πρώτες 30–60 λεπτά:

```bash
# α) Πηγαίνει δουλειά στο νέο μοντέλο; (το label `model` αλλάζει)
metric 'triage_llm_tokens_total'
metric 'triage_llm_latency_ms_count'

# β) Πόσο αργεί; (sum / count = μέσος όρος ms)
metric 'triage_llm_latency_ms_sum'

# γ) Ανοίγει το κύκλωμα;
metric triage_circuit_breaker_open       # πρέπει να μένει 0

# δ) Υπάρχουν schema-misses με το νέο μοντέλο;
m 'db.classification_audit.countDocuments({ model: "<ΝΕΟ_SLUG>", parsedResult: null, rawResponse: { $ne: "" } })'

# ε) Άλλαξε η ποιότητα των αποφάσεων;
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/admin/shadow-report" \
  | jq '{byDecisionPath, confidenceDistribution}'
```

Τα δύο σήματα που σημαίνουν «γύρνα πίσω αμέσως»:

- **(δ) μη μηδενικό** → το μοντέλο δεν τηρεί το schema παρά τη δήλωσή του.
- **`byDecisionPath.FALLBACK` ανεβαίνει** → οι κλήσεις αποτυγχάνουν.

Το `classification_audit` κρατά το `model` ανά κλήση, οπότε η σύγκριση παλιού
και νέου γίνεται από τα ίδια δεδομένα:

```bash
m 'db.classification_audit.aggregate([{ $group: { _id: "$model", n: { $sum: 1 }, avgLatency: { $avg: "$latencyMs" }, avgIn: { $avg: "$inputTokens" }, avgOut: { $avg: "$outputTokens" }, misses: { $sum: { $cond: [{ $eq: ["$parsedResult", null] }, 1, 0] } } } }]).toArray()'
```

Rollback: βάλε πίσω το προηγούμενο slug και restart. Καμία άλλη ενέργεια —
κανένα schema, καμία εγγραφή δεν εξαρτάται από το μοντέλο.

---

## 10. Πώς προσθέτεις κατηγορία ή department

### Κατηγορία (`category`)

Το `category` **δεν είναι πεδίο ticket του Desk** — είναι **tag** (D4). Το
picklist του Desk έχει τα εργοστασιακά `General | Defects`, που δεν λένε
τίποτα για hosting, και δεν εμφανίζεται καν στη φόρμα δημιουργίας. Άρα το
taxonomy είναι **δικό μας** και η αλλαγή του δεν απαιτεί **καμία**
παραμετροποίηση στο Zoho Desk.

Οι 8 τρέχουσες τιμές:

```
hosting | domains | email | ssl | website | billing | technical | other
```

**Τα αρχεία που αγγίζεις — δύο:**

| Αρχείο | Τι αλλάζεις |
|---|---|
| `apps/api/src/classification/llm/classification.schema.ts` | Το `CLASSIFICATION_CATEGORIES` (το enum) **και** το `CATEGORY_DESCRIPTIONS` (η περιγραφή που εξηγεί στο μοντέλο τι σημαίνει το slug) |
| `apps/api/src/classification/llm/prompt.ts` | Ανέβασε το `PROMPT_VERSION` (`'v1'` → `'v2'`) |

Τα υπόλοιπα ακολουθούν αυτόματα: το JSON Schema του `response_format`
παράγεται **από** το zod object (μία πηγή αλήθειας), και η λίστα κατηγοριών
μπαίνει στο system prompt από τα ίδια constants. Δεν υπάρχει τρίτο σημείο να
ξεχάσεις.

Το `PROMPT_VERSION` δεν είναι διακοσμητικό: γράφεται σε **κάθε** εγγραφή του
`classification_audit`, οπότε είναι ο μόνος τρόπος να συγκρίνεις αποδόσεις
πριν και μετά:

```bash
m 'db.classification_audit.aggregate([{ $group: { _id: "$promptVersion", n: { $sum: 1 } } }]).toArray()'
```

**Ροή εργασίας (TDD, υποχρεωτικό):**

```bash
# 1. RED — τα υπάρχοντα tests κλειδώνουν τη λίστα· άλλαξέ τα πρώτα και δες τα κόκκινα
pnpm test -- src/classification/llm/prompt.spec.ts   # μονοπάτι σχετικό με apps/api
pnpm test -- src/classification/llm/classification.schema.spec.ts

# 2. GREEN — άλλαξε τα δύο αρχεία
# 3. Όλα πράσινα
pnpm test && pnpm test:e2e && pnpm lint && pnpm build
```

**Καμία migration στη Mongo.** Το `decision` του `processed_messages` είναι
`SchemaTypes.Mixed` ακριβώς γι' αυτό. Οι παλιές εγγραφές κρατούν την παλιά
κατηγορία και δεν σκάει τίποτα.

**Προσοχή στη διαγραφή κατηγορίας:** τα ήδη δημιουργημένα ticket κρατούν το
παλιό tag στο Desk. Το service δεν πειράζει υπάρχοντα ticket.

### Department

**Δεν αγγίζεις κώδικα** (D20). Τα τμήματα είναι ρύθμιση: η λίστα
`zohoDeskDepartments`, μία γραμμή ανά τμήμα — και ο τόπος της είναι το
**`$UI_URL/settings` → «Αντιστοίχιση τμημάτων»**, όπου το Zoho department κάθε
γραμμής επιλέγεται από λίστα αντί να γραφτεί στο χέρι.

| Πεδίο | Τι είναι |
|---|---|
| `key` | Σταθερό slug (`sales`, `technical`). **Αυτό βλέπει το μοντέλο** και αυτό γράφεται στο audit |
| `label` | Ανθρώπινο όνομα για το UI |
| `description` | **Πότε** επιλέγεται αυτό το τμήμα. Πάει αυτούσιο στο prompt — εδώ κρίνεται η ποιότητα της διαλογής |
| `zohoDepartmentId` | Το ID του department στο Zoho Desk |

**Πρώτα βρες τα πραγματικά IDs** — μην τα μαντέψεις:

```bash
pnpm zoho:discover
```

Το script τυπώνει τα departments του org με τα IDs τους. Το ίδιο δίνει και το
`GET /admin/discovery/desk/departments?orgId=…`, που τροφοδοτεί το UI.
Υπενθύμιση από το D14: το department ID που είχε δοθεί αρχικά ως «Sales» στην
προδιαγραφή **δεν υπάρχει** — τα πραγματικά (`Support`, `Sales`) είναι στο
[`plan/DECISIONS.md`](../plan/DECISIONS.md) και τα επιβεβαιώνει το script.

Το PUT απορρίπτει (422 `DEPARTMENT_NOT_IN_ORG`) κάθε γραμμή που δείχνει σε
department εκτός του οργανισμού, λέγοντας **ποιο `key`** φταίει.

**Η περιγραφή είναι το μόνο που καθοδηγεί το μοντέλο.** Γράψε τι ζητά ο
πελάτης, όχι πώς λέγεται το τμήμα εσωτερικά: «προσφορές, τιμολόγηση, νέες
συνδρομές, ερωτήσεις πριν την αγορά» δουλεύει· «τμήμα Β» όχι.

**Κενή λίστα σημαίνει «όπως πριν»** (D3): κανένα πεδίο τμήματος στο συμβόλαιο
με το LLM και κάθε ticket στο `zohoDeskDefaultDepartmentId`. Η ρύθμιση αυτή
παραμένει υποχρεωτική και είναι η απάντηση στο «πού πάει το ticket όταν δεν
υπάρχει αντιστοίχιση».

**Ο κανόνας ασφαλείας άλλαξε** (D20). Όταν το μοντέλο δεν είναι σίγουρο για το
τμήμα — `departmentConfidence` κάτω από το `llmDepartmentConfidenceThreshold`
(default `0.7`) — **δεν δημιουργείται ticket**. Το μήνυμα πάει
`NEEDS_REVIEW/LOW_DEPARTMENT_CONFIDENCE` και στον φάκελο `/Review`.

Αυτό **δεν** είναι «ticket που δεν δημιουργήθηκε ποτέ»: το email κάθεται σε
φάκελο που κοιτάζει άνθρωπος, με το `NEEDS_REVIEW` στη Mongo και ορατό στο
shadow report. Κανένας πελάτης δεν χάνεται. Το εναλλακτικό — ticket στο
προεπιλεγμένο τμήμα — παράγει σιωπηλά λάθος που **κανείς δεν ξέρει ότι είναι
λάθος**, και είναι ακριβώς αυτό που η ενότητα ήθελε να αποφύγει.

Αν τα review γεμίσουν, το πρόβλημα είναι οι **περιγραφές**, όχι το κατώφλι.
Διόρθωσε πρώτα αυτές· το κατώφλι κατεβαίνει μόνο συνειδητά.

### Priority — γιατί **δεν** το αλλάζεις ελεύθερα

Σε αντίθεση με το `category`, το `priority` **είναι** πραγματικό picklist του
Desk και δέχεται **μόνο** `High | Medium | Normal` (D13). Το αρχικό spec είχε
`Low` και `Urgent` — δύο τιμές που το Desk **απορρίπτει**, και το πρώτο ticket
με `Urgent` θα έσκαγε. Δεν υπάρχει μεταφραστικό στρώμα: ό,τι παράγει το LLM
πάει αυτούσιο στο Desk.

Αν χρειαστεί αλλαγή, πρώτα άλλαξε το picklist **στο Zoho Desk**, επιβεβαίωσε
με `pnpm zoho:discover`, και μόνο μετά άλλαξε το `CLASSIFICATION_PRIORITIES`
στο `classification.schema.ts`.

---

## 11. Πότε τρέχεις `pnpm smoke` και τι σημαίνει η αποτυχία

Το `scripts/smoke-admin-api.mjs` (T36) ελέγχει σε ζωντανό instance ό,τι τα
unit/e2e δεν μπορούν: ότι τα σχήματα απάντησης του πραγματικού Zoho ταιριάζουν
με τα DTO, και ότι η **τρέχουσα** ρύθμιση του instance αντιστοιχεί σε
πράγματα που υπάρχουν πραγματικά (λογαριασμός, φάκελοι, org, department,
μοντέλο).

### Πότε τρέχει

- Σε κάθε αλλαγή token, org ή λογαριασμού.
- **Οπωσδήποτε** στη μετάβαση demo → production (D14), αφού τρέξει το
  `pnpm zoho:discover --env-file apps/api/.env.production` και πριν αλλάξεις το `apps/api/.env`
  του instance.
- Μετά από κάθε `PUT /admin/settings` σε production, ως ανεξάρτητη
  επιβεβαίωση πέρα από το `ready: true` της απάντησης.

### Χρήση

```bash
pnpm smoke                       # read-only, http://localhost:3000
pnpm smoke -- --url https://…    # άλλο instance
pnpm smoke -- --write            # και ο κύκλος εγγραφής (pollPageSize), με επαναφορά
pnpm smoke -- --json             # μηχανικά αναγνώσιμη έξοδος
```

Το bearer token διαβάζεται από `ADMIN_BEARER_TOKEN` (μεταβλητή περιβάλλοντος,
αλλιώς από `apps/api/.env`, D21). Το script βρίσκει μόνο του το `.env` με
άγκυρα τη δική του θέση μέσα στο repo — όχι το cwd (T55) — οπότε δουλεύει
σκέτο, χωρίς export, από όποιον κατάλογο κι αν τρέξεις:

```bash
pnpm smoke
```

**Μη-καταστροφικό**: μιλά μόνο μέσω του HTTP API — καμία σύνδεση σε
Mongo/Redis, κανένα σβήσιμο. Το `--write` αγγίζει **μόνο** το `pollPageSize`
(αβλαβής ρύθμιση, ποτέ folder/org/model/department) και το επαναφέρει στην
αρχική τιμή, ακόμη κι αν κάποιος έλεγχος στο ενδιάμεσο αποτύχει.

### Exit codes

| Code | Σημαίνει | Ενέργεια |
|---|---|---|
| `0` | Όλοι οι έλεγχοι πέρασαν | — |
| `1` | Το instance απάντησε αλλά κάποιος έλεγχος απέτυχε — «το σύστημα είναι λάθος» | Δες ποιος έλεγχος (`✗` στο output) και διόρθωσε τη ρύθμιση ή το Zoho/OpenRouter που δεν ταιριάζει |
| `2` | Δεν μπόρεσε καν να τρέξει — «δεν το βρήκα» | Έλεγξε ότι το instance είναι πάνω (`curl $URL/health`) και ότι το `ADMIN_BEARER_TOKEN` είναι σωστό |

Η διάκριση 1/2 έχει σημασία: exit 2 σημαίνει «δεν μπόρεσα να ελέγξω τίποτα»,
όχι «όλα είναι χαλασμένα».

### Τι ελέγχει

Πέρα από υγεία (`/health`, `/health/ready`), auth (401 χωρίς token), και τα
σχήματα των endpoints ρυθμίσεων/discovery, ο πυρήνας της αξίας είναι πέντε
διασταυρώσεις **τρέχουσας ρύθμισης ↔ πραγματικά δεδομένα**:

- ο λογαριασμός (`zohoMailAccountId`) υπάρχει στο `mail/accounts`
- και τα τέσσερα folder IDs υπάρχουν στο `mail/folders`
- το org (`zohoDeskOrgId`) υπάρχει στο `organizations` **και** είναι `accessible`
- το department (`zohoDeskDefaultDepartmentId`) υπάρχει στα `departments` του org
- το μοντέλο (`openRouterModel`) υπάρχει στα `models` **με** `supportsStructuredOutputs`

Αυτά είναι ακριβώς τα δύο ευρήματα του T35 (§ αυτού του runbook, D14) που
έγιναν αυτοματοποιημένος έλεγχος αντί για χειροκίνητο τρέξιμο.

---

## 12. «Ήρθε email και δεν έγινε ticket»

Το πιο συχνό ερώτημα, και το μόνο που ξεκινά από **ένα** μήνυμα αντί από
μετρική. Η απάντηση είναι στο `$UI_URL/triage` — όχι στα logs, όχι στη Mongo.

### Βήμα 1: βρες το μήνυμα

Άνοιξε το **`$UI_URL/triage`** και γράψε στην αναζήτηση τη διεύθυνση του
αποστολέα ή λέξη από το θέμα. Τα φίλτρα status / «ποιος έκρινε» / ημερομηνιών
στενεύουν τη λίστα. Ισοδύναμα, με curl:

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$BASE_URL/admin/messages?q=<αποστολέας ή θέμα>&pageSize=20" | jq '.items'
```

### Βήμα 2: δεν εμφανίζεται καθόλου

Τότε το μήνυμα **δεν έφτασε ποτέ στην pipeline** — το πρόβλημα είναι ανάντη
της ταξινόμησης:

```bash
curl -s "$BASE_URL/health/ready" | jq '.status'   # UNCONFIGURED → σενάριο 0/1
metric triage_settings_ready                      # 1 = ρυθμισμένο
r GET poller:watermark                            # πόσο πίσω είναι ο poller;
metric 'triage_poll_cycle_ms_count'               # τρέχει καθόλου κύκλος;
```

| Εύρημα | Αιτία | Ενέργεια |
|---|---|---|
| `triage_settings_ready 0` | `UNCONFIGURED` — ο poller είναι σε παύση | Σενάριο 0 (ρύθμιση), σενάριο 1 (διάγνωση) |
| `triage_poll_cycle_ms_count` δεν ανεβαίνει | `POLLER_ENABLED=false`, ή δεν κρατά κανείς το lock | Έλεγξε τη ρύθμιση «Ενεργός poller» στο `$UI_URL/settings` και το `r GET poller:lock` |
| Ο κύκλος τρέχει, το μήνυμα λείπει | Το email **δεν ήταν στον φάκελο που σαρώνεται**, ή είναι παλαιότερο από το watermark της πρώτης εκκίνησης | Δες σε ποιον φάκελο κάθεται στο Zoho Mail· ο poller σαρώνει **μόνο** τον `ZOHO_MAIL_INBOX_FOLDER_ID` |
| Είναι μόλις λίγων λεπτών | Δεν πρόλαβε ο κύκλος (default 90'') | Περίμενε έναν κύκλο |

### Βήμα 3: εμφανίζεται — τι λέει η έκβασή του

Άνοιξε τη λεπτομέρειά του (`$UI_URL/triage/<zohoMessageId>`). Δείχνει την
απόφαση, τον **λόγο** της, τον φάκελο στον οποίο μετακινήθηκε, και ολόκληρο το
audit της κλήσης στο LLM.

| Έκβαση | Τι σημαίνει | Ενέργεια |
|---|---|---|
| **Ticket** (`TICKETED`/`APPENDED`) με `deskTicketId` | Έγινε — απλώς κάπου αλλού από όπου το έψαχνες. Αν το `APPENDED`, μπήκε ως σχόλιο σε **υπάρχον** ticket του ίδιου thread (κανόνας 3) | Άνοιξε το ticket με το id του |
| Ticket **με `shadowMode: true`** | Η απόφαση ήταν σωστή, αλλά **τίποτα δεν γράφτηκε** στο Desk: το σύστημα είναι σε shadow mode | Σενάριο 8 (κλείσιμο shadow mode) |
| Ticket **με `deskWritesEnabled: false`** | Η απόφαση ήταν σωστή και το email τακτοποιήθηκε κανονικά στο Mail, αλλά οι εγγραφές στο Desk είναι **ρητά κλειστές** (D29) — το κενό `deskTicketId` δεν είναι αποτυχία. Το UI το δείχνει με δικό του badge | Σενάριο 8, σκαλί 3 (`DESK_WRITES_ENABLED=true`) |
| **Απορρίφθηκε** με λόγο `AUTO_SUBMITTED`, `DROP_SENDER` ή `BLOCKED_DOMAIN` | Το έκοψε ο rule engine, deterministic — όχι το μοντέλο | `DROP_SENDER`/`BLOCKED_DOMAIN`: βγάλε τον αποστολέα/domain από τις λίστες στο `$UI_URL/settings`. `AUTO_SUBMITTED`: ο αποστολέας στέλνει με header αυτόματης απάντησης — σωστή απόρριψη |
| **Απορρίφθηκε** με λόγο `NOT_SUPPORT_REQUEST` | Το έκρινε το **μοντέλο** θόρυβο, με confidence πάνω από το `LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD` | Διάβασε το `reasoning` στη λεπτομέρεια. Αν είναι λάθος, **ανέβασε** το κατώφλι (πιο δύσκολη η απόρριψη) — μην κατεβάσεις το άλλο |
| **Χρειάζεται κρίση** (`NEEDS_REVIEW`) | Το μήνυμα είναι στον φάκελο `/Review` και περιμένει άνθρωπο. Ο λόγος ξεχωρίζει το «δίστασε» από το «δεν δούλεψε»: `LOW_CONFIDENCE`, `LOW_DEPARTMENT_CONFIDENCE` → δίστασε· `LLM_UNAVAILABLE`, `LLM_ERROR`, `LLM_INVALID_OUTPUT` → δεν δούλεψε· `CONTENT_UNAVAILABLE`, `CONTENT_EMPTY` → δεν υπήρχε τι να ταξινομηθεί | «Δίστασε» → σενάριο 4 (κατώφλια, περιγραφές τμημάτων). «Δεν δούλεψε» → σενάρια 3 και 4. `CONTENT_*` → το `/content` ή το `/originalmessage` δεν έδωσαν κείμενο: σενάριο 5 |
| **`CLAIMED`** | Κόλλησε πριν την επεξεργασία | Σενάριο 7 |
| **`FAILED`** | Εξάντλησε τις ανακτήσεις· το `lastError` φαίνεται στη λεπτομέρεια | Σενάρια 5, 6 ή 2, ανάλογα με το σφάλμα |

### Βήμα 4: το ticket έγινε, αλλά το email έμεινε στα εισερχόμενα

**Πρώτα έλεγξε το disposition της έκβασης** (`ZOHO_MAIL_TICKETED_DISPOSITION`
στο `GET /admin/settings`, D24). Αν είναι `label`, το email **μένει** στο
inbox σκόπιμα — δες «Τι δεν κάνει το service» παραπάνω. Δεν είναι πρόβλημα,
είναι το σχεδιασμένο αποτέλεσμα· έλεγξε αντ' αυτού ότι πήρε την ετικέτα.

Αν το disposition είναι `move`/`both`, διαφορετικό πρόβλημα, και **σκόπιμα**
αθόρυβο: το `finalize` γράφει πρώτα στη Mongo και μετά μετακινεί· αποτυχία
της μετακίνησης βγάζει `warn` και **δεν** αλλάζει το status (η Mongo είναι η
πηγή αλήθειας, όχι ο φάκελος).

```bash
# Στα logs του api, για το συγκεκριμένο μήνυμα
grep '<zohoMessageId>' <logs> | grep -i 'μετακίν'
```

Συνήθης αιτία: λάθος ή ανύπαρκτο folder id (σενάριο 1, `FOLDER_NOT_FOUND`) ή
401/403 στο Mail (σενάριο 5). Η αντιστοίχιση status ↔ φάκελος είναι στο
σενάριο 8.

---

## 13. Πώς ελέγχω τι έφυγε στο LLM

Το redaction είναι fail-closed αλλά **τεκμηριωμένα ατελές** (D25, κενά 1–16).
Ο μόνος τρόπος να δεις τι πραγματικά πέρασε δεν είναι η λίστα των κενών —
είναι το κείμενο που στάλθηκε, ανά μήνυμα.

### Πού το βλέπεις

**`$UI_URL/triage`** → λεπτομέρεια μηνύματος (`$UI_URL/triage/<zohoMessageId>`)
→ **χρονολόγιο ταξινομήσεων** → άνοιξε το **«Τι στάλθηκε στο μοντέλο
(αυτούσιο)»**.

Δείχνει το **user message όπως έφυγε** (D30): τη γραμμή οδηγίας, τον
αποστολέα **αυτούσιο** (D25, κενό 2 — τα emails και τα domains δεν
αφαιρούνται ποτέ, είναι ρητή απόφαση), το **λογοκριμένο** θέμα, το
**λογοκριμένο** σώμα, και τους δύο οριοθέτες με τον nonce της κλήσης. Ό,τι
βλέπεις εκεί το είδε ο πάροχος — τίποτα λιγότερο, τίποτα παραπάνω.

Το system μέρος **δεν** αποθηκεύεται: χτίζεται μόνο από ρυθμίσεις, κανένα
κομμάτι του email δεν φτάνει εκεί, και ταυτοποιείται από τα `promptVersion` /
`settingsVersion` της ίδιας εγγραφής. Αν θέλεις να το δεις, το παράγουν οι
τρέχουσες ρυθμίσεις — όχι το audit.

Το ίδιο πεδίο απευθείας από τη Mongo, για ένα μήνυμα ή για σάρωση:

```bash
m 'db.classification_audit.find({ zohoMessageId: "<ID>" }, { sentPrompt: 1, promptVersion: 1, model: 1, createdAt: 1 }).sort({ createdAt: 1 }).toArray()'
```

### Κενό «Τι στάλθηκε στο μοντέλο»

Όταν το `sentPrompt` είναι κενό, το UI **δεν** δείχνει καθόλου αυτό το
πτυσσόμενο — δείχνει στη θέση του το παλιό «Τι είδε το μοντέλο
(καθαρισμένο)», δηλαδή μόνο το λογοκριμένο σώμα (`redactedInput`). Δύο μόνο
αιτίες:

| Τι βλέπεις | Τι σημαίνει |
|---|---|
| Κενό `sentPrompt`, `model` κενό, `rawResponse` κενό | **Καμία κλήση δεν έγινε** — το circuit breaker ήταν ανοιχτό (σενάριο 3). Το prompt δεν χτίστηκε καν |
| Κενό `sentPrompt`, αλλά υπάρχει `model` και απάντηση | **Εγγραφή πριν το T72**, όταν το πεδίο δεν υπήρχε. Καμία backfill δεν έγινε και δεν πρόκειται — τα παλιά documents μένουν ως έχουν |

Γεμάτο `sentPrompt` με κενό `rawResponse` **δεν** είναι ανωμαλία: το κείμενο
έφυγε και η απάντηση δεν ήρθε (timeout, δικτυακή αστοχία, 5xx). Αυτό ακριβώς
θέλεις να μπορείς να δεις.

Μήνυμα που ο redactor **μπλόκαρε** (`CONTENT_BLOCKED_SENSITIVE`, D25) δεν έχει
καθόλου εγγραφή στο χρονολόγιο: δεν έγινε κλήση, άρα δεν γράφτηκε audit. Άδειο
χρονολόγιο σε `NEEDS_REVIEW` με αυτόν τον λόγο είναι το **αναμενόμενο**.

### Αν δεις ευαίσθητο δεδομένο να έχει περάσει

Πρώτα ταυτοποίησε **ποιο κενό** του D25 το άφησε να περάσει — κωδικός χωρίς
λέξη-κλειδί (κενό 3), token με ελληνικό γράμμα (κενό 9), base64 μυστικό με `/`
(κενό 15), αλφαβητικός κωδικός μετά από συνδετικό (κενό 16), κ.ο.κ. Το
περιστατικό **ανήκει σε αυτή τη λίστα**: είναι γνωστό όριο του module, όχι bug
που εμφανίστηκε ξαφνικά.

Τι κάνεις:

1. **Κατέγραψέ το** ως περιστατικό, με το `zohoMessageId` και το κενό που το
   εξηγεί. Η λίστα του D25 είναι παραδοτέο του φακέλου συμμόρφωσης — αν το
   περιστατικό δείχνει κενό που **δεν** είναι γραμμένο εκεί, αυτό είναι το
   εύρημα και γράφεται.
2. **Μην επεξεργαστείς τη Mongo με το χέρι.** Το `classification_audit` είναι
   append-only χωρίς TTL (D25, κενό 1): ένα `updateOne` σε ένα document αφήνει
   το ίδιο κείμενο στο `redactedInput` δίπλα, στα backups, και στο ό,τι έχει
   ήδη φύγει στον πάροχο — δηλαδή δεν διορθώνει τίποτα και καταστρέφει το
   ίχνος. Η διαγραφή δεδομένων του audit είναι δική της απόφαση, δεν υπάρχει
   ακόμη, και δεν αυτοσχεδιάζεται σε τερματικό.
3. **Η διόρθωση ζει στο redaction**, όχι στο audit: νέο pattern στη στρώση που
   του ανήκει, με fixture που το αποδεικνύει (D25, «Πώς προστίθεται νέο
   pattern»). Τα `common/text/*` είναι **security boundary** — κάθε αλλαγή
   θέλει review, όσο μικρή κι αν φαίνεται.
4. Αν το ευαίσθητο ήταν **κωδικός πελάτη**, η λειτουργική ενέργεια είναι έξω
   από το service: ο agent ζητά από τον πελάτη να τον αλλάξει. Το service δεν
   στέλνει ποτέ email (δες «Τι δεν κάνει το service»).

---

## Τι **δεν** κάνει το service

Ρητά non-goals. Δεν είναι «δεν προλάβαμε» — είναι σχεδιαστικές αποφάσεις, και
το να χτιστεί κάτι πάνω στην αντίθετη υπόθεση θα κοστίσει.

| Non-goal | Τι σημαίνει στην πράξη |
|---|---|
| **Ενέργειες από το UI** | Το web υπάρχει (D22) αλλά είναι **read-only** (D23): δείχνει και ρυθμίζει, δεν επεμβαίνει σε μηνύματα. Κανένα replay, approve ή re-classify — κάθε τέτοια πράξη θέλει δικές της αποφάσεις για idempotency και συνέπεια με τους φακέλους (D16). Η ανθρώπινη δουλειά πάνω σε μήνυμα γίνεται στο **Zoho Desk** και στον φάκελο **Review** του Zoho Mail, εκεί που ήδη δουλεύουν οι agents. |
| **Authentication στο web** | Καμία οθόνη login, κανένας χρήστης, κανένας ρόλος (D22). Το `ADMIN_BEARER_TOKEN` το βάζει ο Nitro proxy — άρα όποιος φτάνει στη θύρα 3001 έχει πλήρη πρόσβαση στο admin API. Ο dev server δένει σε `localhost`· το production build δένει σε `0.0.0.0` εκτός αν του δοθεί `HOST=127.0.0.1`. Σε καμία από τις δύο περιπτώσεις δεν εκτίθεται το UI στο δίκτυο χωρίς πρώτα απόφαση για authentication. |
| **Ζωντανές κλήσεις Zoho ανά προβολή** | Το UI διαβάζει **μόνο** τη Mongo (D23). Τα rate limits του Zoho ανήκουν στην pipeline, όχι σε ένα refresh του browser. Εξαίρεση: το discovery μέσα στη φόρμα ρυθμίσεων, όπου ο άνθρωπος ζητά ρητά φρέσκια λίστα. Το σώμα του email δεν φαίνεται πουθενά — δεν αποθηκεύεται καν. |
| **Multi-tenancy** | Ένας λογαριασμός Mail, ένα Desk organization, ένα σύνολο credentials ανά instance. Κανένα `tenantId` πουθενά στα schemas. Δεύτερος πελάτης = δεύτερο deployment με δικό του `apps/api/.env`. |
| **Απαντήσεις σε πελάτες** | Το service **δεν στέλνει ποτέ email**. Δημιουργεί ticket, προσθέτει σχόλιο, μετακινεί μηνύματα σε φακέλους. Η επικοινωνία με τον πελάτη είναι πάντα ανθρώπινη. Τα Mail scopes είναι `READ` + `UPDATE` (μετακίνηση), ποτέ `SEND`. |
| **Επεξεργασία attachments** | Τα συνημμένα **δεν** κατεβαίνουν, δεν αναλύονται και δεν ανεβαίνουν στο Desk. Το ticket παίρνει tag `has-attachment` ώστε ο agent να ξέρει ότι υπάρχουν και να τα ζητήσει — αλλιώς η πληροφορία θα χανόταν σιωπηλά. |
| **Docker / K8s deployment** | Το `docker-compose.yml` σηκώνει **μόνο** Mongo και Redis για τοπική ανάπτυξη. Δεν υπάρχει `Dockerfile`, δεν υπάρχουν manifests. Το service τρέχει ως `pnpm start:prod` — δηλαδή `node dist/main` **με cwd το `apps/api/`**, ώστε να βρεθεί το `apps/api/.env`. Το UI, όταν χρειάζεται, με `PORT=3001 pnpm --filter @auto-tickets/web preview`. |
| **CI** | Κανένα pipeline, κανένα workflow. Τα `pnpm test`, `pnpm test:e2e`, `pnpm lint`, `pnpm build` τρέχουν τοπικά και είναι η προϋπόθεση για κάθε merge. |
| **Επιπλέον caching** | Καμία cache πέρα από τα access tokens (in-memory ανά service, με προληπτικό refresh στα 55'). Καμία cache απαντήσεων LLM, καμία cache επαφών Desk. Το prompt caching του OpenRouter είναι πίσω από flag (`OPENROUTER_ENABLE_PROMPT_CACHE`) και **default off**. |

Δύο ακόμη όρια που δεν είναι στη λίστα των non-goals αλλά προκαλούν την ίδια
παρανόηση:

- **Δεν γίνεται επανεπεξεργασία.** Ένα μήνυμα που πήγε σε `NEEDS_REVIEW` δεν
  ξαναμπαίνει ποτέ αυτόματα στην pipeline. Είναι στον φάκελο Review και το
  αναλαμβάνει άνθρωπος. Αυτό είναι σκόπιμο: αυτόματο retry θα σήμαινε ότι ένα
  μήνυμα μπορεί να γίνει ticket **αφού** ο agent το έχει ήδη δει και χειριστεί.
- **Δεν δημιουργούνται φάκελοι, ούτε ετικέτες.** Τους φακέλους
  `Review`/`Ticketed`/`Skipped` τους φτιάχνει **μόνο** το
  `scripts/zoho-discover.mjs --create-folders` (D15, D16) — και δεν υπάρχει
  αντίστοιχο `--create-labels` (D24): το app διαβάζει IDs φακέλων/ετικετών
  από τη ρύθμιση και τίποτα άλλο, ποτέ δεν δημιουργεί τον προορισμό μόνο του.
- **Σε `label` το inbox δεν αδειάζει ποτέ — σχεδιασμός, όχι διαρροή (D24).**
  Ένα μήνυμα με disposition `label` μένει στο inbox με ετικέτα· ο poller το
  ξαναβλέπει σε κάθε κύκλο και το απορρίπτει στο claim (idempotent — καμία
  διπλή επεξεργασία). Συνέπεια: «πόσο γεμάτο είναι το inbox» παύει να είναι
  δείκτης υγείας όταν χρησιμοποιείται `label`/`both` — μην το βάλεις σε alert.
- **Οι κανόνες τακτοποίησης SKIPPED (`ZOHO_MAIL_SKIPPED_RULES`, D28) δεν
  αγγίζουν ό,τι απορρίπτει ο rule engine, δεν στέλνουν τίποτα σε ανθρώπινο
  έλεγχο, και δεν επικυρώνονται από το readiness.** Ένα `noreply@` κ.λπ. που
  κόβεται πριν το LLM παίρνει πάντα την προεπιλεγμένη έκβαση των SKIPPED — ο
  μοχλός είναι το `dropSenders`, όχι η λίστα κανόνων. Κάτω από το
  `LLM_SKIPPED_RULE_CONFIDENCE_THRESHOLD` (ή `skippedRule: none`) ισχύει η
  ίδια προεπιλογή, ποτέ `NEEDS_REVIEW`. Το `folderId`/`labelId` ενός κανόνα
  δεν ελέγχεται στο `/health/ready` — λάθος id γίνεται ορατό μόνο ως
  `MOVE_FAILED`/`LABEL_FAILED` στα logs του act stage τη στιγμή που
  εφαρμόζεται, όχι ως κλειστό gate. Λεπτομέρειες και σχήμα JSON: README,
  «Κανόνες τακτοποίησης των SKIPPED».

---

## Παράρτημα: γρήγορα queries

```bash
# Κατανομή status × decisionPath
m 'db.processed_messages.aggregate([{ $group: { _id: { status: "$status", path: "$decisionPath" }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray()'

# Τα τελευταία 20 μηνύματα
m 'db.processed_messages.find({}, { zohoMessageId: 1, status: 1, decisionPath: 1, deskTicketId: 1, shadowMode: 1, receivedTime: 1 }).sort({ receivedTime: -1 }).limit(20).toArray()'

# Ένα συγκεκριμένο μήνυμα, πλήρες
m 'db.processed_messages.findOne({ zohoMessageId: "<ID>" })'

# Το audit trail του ίδιου μηνύματος
m 'db.classification_audit.find({ zohoMessageId: "<ID>" }).sort({ createdAt: 1 }).toArray()'

# Κόστος tokens ανά μοντέλο
m 'db.classification_audit.aggregate([{ $group: { _id: "$model", calls: { $sum: 1 }, inTokens: { $sum: "$inputTokens" }, outTokens: { $sum: "$outputTokens" } } }]).toArray()'

# Πόσα threads έχουν ήδη ticket
m 'db.thread_ticket_map.countDocuments({})'

# Κατάσταση της ουράς με μια ματιά
r EVAL "return { redis.call('LLEN','bull:triage:wait'), redis.call('LLEN','bull:triage:active'), redis.call('ZCARD','bull:triage:delayed'), redis.call('ZCARD','bull:triage:failed') }" 0

# Πού βρίσκεται το watermark του poller
r GET poller:watermark

# Κρατάει κάποιο instance το lock του poller;
r GET poller:lock
r TTL poller:lock

# Όλες οι μετρικές μαζί
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$BASE_URL/metrics" | grep '^triage_'
```
