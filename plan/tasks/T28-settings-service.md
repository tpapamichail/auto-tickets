# T28 — `SettingsService`: Mongo → env → default

    Status: done
    Phase: 8
    depends_on: T26, T27
    blocks: T29, T30, T31

## Στόχος

Ένα service που δίνει τις λειτουργικές ρυθμίσεις με την αλυσίδα **Mongo → env
→ default** (D17), με TTL cache 30'' και **immutable snapshots**.

Είναι το task που μεταφέρει ~13 καταναλωτές από το `AppConfigService` στον
`SettingsService`.

## Αρχεία

- `src/config/settings.service.ts` **(νέο)**
- `src/config/settings.service.spec.ts` **(νέο)**
- `src/config/settings.types.ts` **(νέο)** — ο τύπος `SettingsSnapshot`
- `src/config/config.module.ts` (δήλωση + export)
- `src/config/app-config.service.ts` (αφαίρεση των λειτουργικών getters)
- Οι καταναλωτές (δες §4)

## Τι να κάνεις

### 1. Το συμβόλαιο

```ts
/** Πλήρες, immutable, με κάθε ρύθμιση επιλυμένη. Ποτέ partial. */
snapshot(): Promise<SettingsSnapshot>

/** Οι required ρυθμίσεις που λείπουν. Κενή λίστα → configured. */
missingRequired(): Promise<string[]>

/** Γράφει partial. Πετά SettingsVersionConflictError. Ακυρώνει το cache. */
update(values: Partial<Settings>, opts: {
  expectedVersion: number;
  changedBy: string;
}): Promise<SettingsSnapshot>

/** Το version της τρέχουσας κατάστασης — το χρειάζεται το UI για το PUT. */
version(): Promise<number>
```

Το `SettingsSnapshot` φέρει `version: number` και
`resolvedFrom: Record<keyof Settings, 'db' | 'env' | 'default'>`. Το τελευταίο
είναι αυτό που επιτρέπει στο UI να δείξει «αυτή η τιμή έρχεται από το `.env`,
δεν την έχεις ορίσει εδώ» — χωρίς αυτό ο χρήστης δεν καταλαβαίνει ποτέ γιατί
μια τιμή που δεν έθεσε έχει την τιμή που έχει.

**Οι τιμές του δεν είναι `Readonly<Settings>` σκέτο.** Το `Settings` του T26
δηλώνει τα οκτώ `REQUIRED_SETTINGS` ως μη-προαιρετικά `string`, αλλά μετά το
D18 η εφαρμογή σηκώνεται και **χωρίς** αυτά. Ένα snapshot που τα υπόσχεται ενώ
λείπουν είναι ψέμα στον compiler, και θα εκδηλωθεί ως κλήση προς το Zoho με
κενό folder ID.

Δύο τύποι, με type guard:

```ts
/** Ό,τι επιστρέφει πάντα ο service. Τα required μπορεί να λείπουν. */
type SettingsSnapshot = Readonly<
  Omit<Settings, RequiredSettingKey> &
  Partial<Pick<Settings, RequiredSettingKey>>
> & { version: number; resolvedFrom: ... };

/** Πλήρες. Το εγγυάται το gate του T29, όχι ο χρήστης του τύπου. */
type ConfiguredSettingsSnapshot = SettingsSnapshot & Required<Pick<Settings, RequiredSettingKey>>;

function isConfigured(s: SettingsSnapshot): s is ConfiguredSettingsSnapshot
```

Έτσι ο compiler επιβάλλει αυτό που το T29 επιβάλλει στο runtime: τα μονοπάτια
που χτυπούν Zoho/OpenRouter δέχονται **μόνο** `ConfiguredSettingsSnapshot`, και
δεν υπάρχει τρόπος να φτάσει εκεί ημιτελής ρύθμιση. Μη λύσεις το πρόβλημα με
κενά strings ή `!` — και τα δύο μεταθέτουν την αποτυχία σε χρόνο εκτέλεσης.

### 2. Η αλυσίδα επίλυσης

Ανά ρύθμιση, με αυτή τη σειρά:

1. `app_settings.values[key]` αν το κλειδί **υπάρχει** (προσοχή: `false`, `0`
   και `[]` είναι έγκυρες τιμές — έλεγχος με `in`/`hasOwnProperty`, **ποτέ**
   με truthiness)
2. `process.env[ENV_TO_SETTING αντίστροφο]`, περασμένο από το zod του T26
3. το default του `SETTINGS_DEFINITION`

Την ανάγνωση του env την κάνει **το ίδιο** το `settings.schema.ts` μονοπάτι,
όχι χειροκίνητο parsing: το comma-separated → `string[]` και το
`'true'`/`'false'` → boolean πρέπει να δουλέψουν όπως πριν, αλλιώς μια
εγκατάσταση που σήμερα δουλεύει με `.env` αλλάζει συμπεριφορά σιωπηλά.

Άκυρη τιμή στο env **δεν κρασάρει** — καταγράφεται ως `warn` και πέφτει στο
default. Το boot δεν σκάει πια (D18).

### 3. Cache

Ένα cached snapshot με TTL 30''. Η ανανέωση γίνεται lazy στο επόμενο
`snapshot()` μετά τη λήξη· καμία περιοδική εργασία.

Δύο απαιτήσεις:

- **Το `update()` ακυρώνει το cache αμέσως** — ο χρήστης που πάτησε
  αποθήκευση πρέπει να δει το αποτέλεσμα, όχι να περιμένει 30''.
- **Ταυτόχρονες κλήσεις κατά τη λήξη μοιράζονται μία ανάγνωση** (in-flight
  promise, ίδιο μοτίβο με το mutex του `ZohoAuthService`). Αλλιώς ένα burst
  jobs μετά τη λήξη χτυπά τη Mongo ταυτόχρονα.
- Αν η Mongo δεν απαντά, ο service επιστρέφει το **τελευταίο γνωστό
  snapshot** με `warn`. Μια στιγμιαία διακοπή της βάσης δεν πρέπει να
  σταματήσει την επεξεργασία email που ήδη τρέχει.

### 4. Μετάβαση των καταναλωτών

Αφαίρεσε από το `AppConfigService` **μόνο** τους getters των λειτουργικών
ρυθμίσεων (D17) και μετάφερε αυτά τα αρχεία στον `SettingsService`:

| Αρχείο | Τι διαβάζει |
|---|---|
| `classification/llm/circuit-breaker.ts` | `llmCircuitBreaker*` |
| `classification/llm/classifier.service.ts` | thresholds |
| `classification/llm/openrouter.client.ts` | `openRouterModel`, app title/url, prompt cache, verify flag |
| `classification/rules/rule-engine.service.ts` | `blockedDomains`, `dropSenders` |
| `ingestion/poller.service.ts` | `pollerEnabled`, `poll*` |
| `ingestion/watermark.store.ts` | `pollOverlapMinutes` |
| `ingestion/claim-reaper.service.ts` | `claimReaper*` |
| `processing/stages/act.stage.ts` | `shadowMode`, folder IDs, department |
| `processing/stages/llm.stage.ts` | thresholds |
| `processing/stages/normalize.stage.ts` | `maxContentChars` |
| `zoho/mail/zoho-mail.client.ts` | `zohoMailAccountId`, folder IDs, verify flag |
| `zoho/desk/zoho-desk.client.ts` | `zohoDeskOrgId` |
| `metrics/metrics-auth.guard.ts` | `metricsRequireAuth` |

**Τα stages είναι εξαίρεση.** Μη βάλεις `await settings.snapshot()` μέσα σε
stage — τα stages διαβάζουν από το `PipelineContext` και αυτό το στήνει το
**T30**. Σε αυτό το task άφησέ τα να δέχονται το snapshot ως **παράμετρο**
της μεθόδου τους (`execute(ctx, settings)`), και ο caller τους περνά προσωρινά
ένα φρέσκο snapshot. Το T30 αντικαθιστά τον caller, όχι τα stages.

**Ο `PollerService` είναι η δεύτερη εξαίρεση.** Το `pollIntervalSeconds`
ορίζει `setInterval` στο `onModuleInit`. Όταν αλλάξει, το interval πρέπει να
ξαναστηθεί — έλεγξε την τιμή σε κάθε κύκλο και αν διαφέρει από την ενεργή,
κάνε reschedule με log. Αλλιώς η ρύθμιση φαίνεται αποθηκευμένη αλλά δεν ισχύει
μέχρι το επόμενο restart, που είναι χειρότερο από το να μην υπήρχε.

### 5. `.env.example`

Ενημέρωσε τα σχόλια: οι λειτουργικές μεταβλητές παύουν να είναι πηγή αλήθειας
και γίνονται **αρχική τιμή** — ισχύουν όσο δεν έχει γραφτεί τιμή στη βάση.
Χώρισε το αρχείο σε δύο ενότητες με ρητή επικεφαλίδα («bootstrap — μόνο εδώ» /
«λειτουργικές — αρχικές τιμές, διαχειρίσιμες από το API»), ώστε να μη γεννιέται
η απορία γιατί μια αλλαγή στο `.env` δεν φαίνεται.

### 6. Τα boot checks δεν αλλάζουν σε αυτό το task

Οι `onModuleInit` των `openrouter.client.ts` και `zoho-mail.client.ts` γίνονται
τώρα `async` πάνω από τον `SettingsService`, αλλά **κρατούν** τη συμπεριφορά
crash-on-boot. Η μετατροπή τους σε readiness gate είναι το T29 — μία αλλαγή
συμπεριφοράς ανά task.

## Acceptance

- Unit tests της αλυσίδας: τιμή μόνο στη βάση → `db`· μόνο στο env → `env`·
  πουθενά → `default`· **και στα δύο → κερδίζει η βάση**.
- Test ότι `false`, `0` και `[]` στη βάση **δεν** πέφτουν στο env fallback.
- Test ότι άκυρη τιμή env → default + warn, **χωρίς exception**.
- Test cache: δεύτερη κλήση μέσα στα 30'' δεν χτυπά τη Mongo· μετά τη λήξη
  χτυπά· `update()` ακυρώνει αμέσως· δύο ταυτόχρονες κλήσεις μετά τη λήξη →
  **μία** ανάγνωση.
- Test ότι όταν η Mongo πετά, επιστρέφεται το τελευταίο snapshot.
- Test ότι το `missingRequired()` επιστρέφει ακριβώς τα `REQUIRED_SETTINGS`
  που λείπουν.
- Regression: `pnpm test` **και** `pnpm test:e2e` πράσινα — τα υπάρχοντα tests
  δεν αλλάζουν συμπεριφορά, γιατί το env fallback καλύπτει ό,τι έδιναν πριν.

## Μην κάνεις

- Μην αφαιρέσεις bootstrap getters από το `AppConfigService` — μόνο τους
  λειτουργικούς.
- Μη βάλεις pub/sub (D17: TTL 30'', ρητή απόφαση).
- Μην αλλάξεις συμπεριφορά boot — είναι T29.
- Μην αγγίξεις το `PipelineContext` — είναι T30.
- Μη γράψεις endpoints — είναι T31.
