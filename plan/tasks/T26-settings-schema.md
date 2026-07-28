# T26 — Settings schema: διαχωρισμός bootstrap ↔ λειτουργικών

    Status: done
    Phase: 8
    depends_on: —
    blocks: T27, T28, T29, T30, T31

## Στόχος

Ένα `settings.schema.ts` που γίνεται η **μοναδική πηγή αλήθειας** για τις
λειτουργικές ρυθμίσεις (D17): validation, defaults, αντιστοίχιση προς τα
ονόματα env, και metadata για τη φόρμα του UI.

Το `env.schema.ts` στενεύει και κρατά **μόνο** τις bootstrap μεταβλητές.

## Αρχεία

- `src/config/settings.schema.ts` **(νέο)**
- `src/config/settings.schema.spec.ts` **(νέο)**
- `src/config/env.schema.ts` (αφαίρεση των λειτουργικών)
- `src/config/env.schema.spec.ts` (προσαρμογή)

## Τι να κάνεις

### 1. Ο διαχωρισμός

Ο πίνακας του **D17** είναι δεσμευτικός. Στο `env.schema.ts` μένουν μόνο:

```
NODE_ENV PORT LOG_LEVEL
MONGO_URI REDIS_HOST REDIS_PORT REDIS_PASSWORD REDIS_TLS
TOKEN_ENCRYPTION_KEY
ZOHO_CLIENT_ID ZOHO_CLIENT_SECRET
ZOHO_MAIL_REFRESH_TOKEN ZOHO_DESK_REFRESH_TOKEN
OPENROUTER_API_KEY ADMIN_BEARER_TOKEN
ZOHO_ACCOUNTS_BASE_URL ZOHO_MAIL_BASE_URL ZOHO_DESK_BASE_URL OPENROUTER_BASE_URL
ZOHO_HTTP_TIMEOUT_MS OPENROUTER_TIMEOUT_MS OPENROUTER_MAX_RETRIES
QUEUE_CONCURRENCY
```

Όλες οι υπόλοιπες μετακομίζουν στο `settings.schema.ts`.

### 2. Η μορφή του settings schema

Κάθε ρύθμιση δηλώνεται **μία φορά**, μαζί με τα metadata της:

```ts
export const SETTINGS_DEFINITION = {
  zohoMailInboxFolderId: {
    schema: z.string().min(1),
    env: 'ZOHO_MAIL_INBOX_FOLDER_ID',
    group: 'zohoMail',
    control: { type: 'folder-select' },
    label: 'Φάκελος εισερχομένων',
    help: 'Ο φάκελος που σαρώνει ο poller.',
    required: true,
    restartRequired: false,
  },
  // ...
} as const satisfies Record<string, SettingDefinition>;
```

Από αυτό **παράγονται** (μην τα γράψεις χειροκίνητα δεύτερη φορά):

- `settingsSchema` — το zod object, για validation του `PUT /admin/settings`.
- `Settings` — ο TypeScript τύπος (`z.infer`).
- `SETTINGS_DEFAULTS` — οι default τιμές.
- `ENV_TO_SETTING` — αντίστροφο mapping `'POLL_PAGE_SIZE' → 'pollPageSize'`,
  για το env fallback του T28.
- `SETTINGS_FORM_SCHEMA` — τα metadata σε σειριοποιήσιμη μορφή, ό,τι θα
  επιστρέφει το `GET /admin/settings/schema` (T31).

### 3. Ονοματολογία

Τα κλειδιά της βάσης και του API είναι **camelCase** (`pollPageSize`), όχι
`SCREAMING_SNAKE`. Το `env` πεδίο κάθε ορισμού κρατά την αντιστοιχία με το
όνομα της env μεταβλητής — αυτή είναι η μόνη θέση όπου συνυπάρχουν οι δύο
γραφές.

### 4. Τύποι control για το UI

Το `control.type` δηλώνει τι widget χρειάζεται, ώστε το UI να μη μαντεύει:

| type | Πού | Σχόλιο |
|---|---|---|
| `folder-select` | τα τέσσερα folder IDs | options από discovery (T31) |
| `department-select` | default department | εξαρτάται από το org |
| `org-select` | Desk org | |
| `model-select` | OpenRouter model | options φιλτραρισμένα σε `structured_outputs` |
| `string-list` | `blockedDomains`, `dropSenders` | add/remove, όχι comma-separated |
| `number` | thresholds, poll, reaper | με `min`/`max`/`step` στο control |
| `boolean` | `shadowMode`, `pollerEnabled`, … | |
| `text` | `openRouterAppTitle`, `openRouterAppUrl` | |

### 5. Τα `required` και το `UNCONFIGURED`

Σημείωσε `required: true` **μόνο** σε ρυθμίσεις χωρίς λογικό default, δηλαδή
αυτές που κάνουν το σύστημα άχρηστο αν λείπουν:

```
zohoMailAccountId, zohoMailInboxFolderId, zohoMailReviewFolderId,
zohoMailTicketedFolderId, zohoMailSkippedFolderId,
zohoDeskOrgId, zohoDeskDefaultDepartmentId, openRouterModel
```

Αυτή η λίστα είναι που ορίζει την κατάσταση `UNCONFIGURED` του T29 — εκθέτησέ
την ως `REQUIRED_SETTINGS`.

### 6. Οι κανόνες validation μεταφέρονται αυτούσιοι

`LLM_*_CONFIDENCE_THRESHOLD` → 0–1. Τα `POLL_*`, `CLAIM_REAPER_*`,
`MAX_CONTENT_CHARS` → θετικοί ακέραιοι. `POLL_OVERLAP_MINUTES` →
μη-αρνητικός. `openRouterAppUrl` → έγκυρο URL, προαιρετικό.

**Εξαίρεση — οι λίστες:** τα `blockedDomains`/`dropSenders` δέχονται πλέον
`string[]` (το API στέλνει array), όχι comma-separated string. Το
normalization —trim, lowercase, φιλτράρισμα κενών— παραμένει, ώστε ο rule
engine να δει ό,τι έβλεπε πάντα. Το comma-separated parsing μένει μόνο στο
μονοπάτι του env fallback (T28).

## Acceptance

- Unit tests: κάθε κατηγορία λάθους (λείπει required, threshold εκτός 0–1,
  αρνητικό `pollPageSize`, άκυρο URL) αποτυγχάνει με σαφές μήνυμα στα ελληνικά.
- Test ότι το `ENV_TO_SETTING` καλύπτει **κάθε** κλειδί του
  `SETTINGS_DEFINITION` — καμία ρύθμιση χωρίς αντιστοιχία env.
- Test ότι `SETTINGS_DEFINITION` και `envSchema` **δεν έχουν επικάλυψη**:
  καμία μεταβλητή δεν ορίζεται και στα δύο. Αυτό το test είναι το φράγμα που
  κρατά τον διαχωρισμό του D17 ζωντανό.
- Test ότι το `SETTINGS_FORM_SCHEMA` είναι JSON-serializable (καμία συνάρτηση,
  κανένα zod object δεν διαρρέει προς το UI).
- `pnpm build` καθαρό.

## Μην κάνεις

- **Μην αγγίξεις το `app-config.service.ts`** — τα getters που δείχνουν σε
  λειτουργικές ρυθμίσεις αφαιρούνται στο **T28**, όταν θα υπάρχει
  αντικαταστάτης. Αν τα σβήσεις τώρα, δεν χτίζει το project.
- Μη γράψεις κώδικα Mongo — είναι T27.
- Μη γράψεις controller ή endpoint — είναι T31.
- Μη διπλασιάσεις τους ορισμούς: **ένα** `SETTINGS_DEFINITION`, όλα τα
  υπόλοιπα παράγονται από αυτό.
