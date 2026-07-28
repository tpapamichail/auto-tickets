# T31 — Admin API: ρυθμίσεις + discovery

    Status: done
    Phase: 8
    depends_on: T28, T29
    blocks: — (το UI της επόμενης φάσης πατά πάνω σε αυτό το συμβόλαιο)

## Στόχος

Το REST συμβόλαιο πάνω στο οποίο θα χτιστεί το Nuxt UI: ανάγνωση και εγγραφή
ρυθμίσεων με validation **πριν** την αποθήκευση, και discovery endpoints ώστε
τα IDs να επιλέγονται από λίστα αντί να ανακαλύπτονται με script.

Αυτό είναι το task που εξαφανίζει τον αρχικό πόνο: κανένα χειροκίνητο τρέξιμο
του `zoho-discover.mjs` για να βρεθεί ένα folder ID.

## Αρχεία

- `src/admin/settings.controller.ts` **(νέο)**
- `src/admin/settings.controller.spec.ts` **(νέο)**
- `src/admin/discovery.controller.ts` **(νέο)**
- `src/admin/discovery.controller.spec.ts` **(νέο)**
- `src/admin/dto/update-settings.dto.ts` **(νέο)**
- `src/admin/admin.module.ts`
- `src/zoho/desk/zoho-desk.client.ts` (`listDepartments`, `listOrganizations`)
- `src/zoho/mail/zoho-mail.client.ts` (`listAccounts`)
- `src/config/settings.schema.ts` (`zohoMailAccountId` → `account-select`)
- `src/classification/llm/openrouter.client.ts` (`listModels`)
- `test/settings.e2e-spec.ts` **(νέο)**

## Τι να κάνεις

### 1. Endpoints ρυθμίσεων

Όλα πίσω από τον υπάρχοντα `BearerGuard`.

```
GET    /admin/settings          → { values, version, resolvedFrom, ready, problems }
GET    /admin/settings/schema   → SETTINGS_FORM_SCHEMA (T26) — το UI χτίζει τη φόρμα
PUT    /admin/settings          → { values: Partial, expectedVersion } → το νέο snapshot
GET    /admin/settings/history  → οι τελευταίες N αλλαγές
```

Το `GET /admin/settings` επιστρέφει **και** την κατάσταση readiness (T29),
ώστε το UI να δείχνει τι λείπει χωρίς δεύτερη κλήση.

### 2. Validation πριν την αποθήκευση — η καρδιά του task

Το `PUT` επικυρώνει, με αυτή τη σειρά, και **γράφει μόνο αν όλα περάσουν**:

1. zod του `settings.schema.ts` (τύποι, εύρη) → `400` με λάθος **ανά πεδίο**
2. οι σημασιολογικοί έλεγχοι του `ReadinessService` (T29), πάνω στις **νέες**
   τιμές: υπάρχουν τα folder IDs; έχει το μοντέλο `structured_outputs`; ανήκει
   το department στο org; → `422` με `problems`
3. `expectedVersion` → `409` σε conflict

Το βήμα 2 τρέχει πάνω στο **υποψήφιο** snapshot (τρέχουσες τιμές + οι
προτεινόμενες), όχι στις αποθηκευμένες. Αλλιώς ένα PUT που αλλάζει ταυτόχρονα
org και department θα ελεγχόταν με το παλιό org.

Η μορφή του σφάλματος είναι μέρος του συμβολαίου — το UI την εμφανίζει δίπλα
στο πεδίο:

```json
{ "statusCode": 422,
  "problems": [
    { "code": "FOLDER_NOT_FOUND", "setting": "zohoMailReviewFolderId",
      "detail": "Ο φάκελος 12345 δεν υπάρχει στον λογαριασμό." }
  ] }
```

### 3. Discovery endpoints

```
GET /admin/discovery/mail/accounts       → [{ id, name, primaryEmail }]
GET /admin/discovery/mail/folders        → [{ id, path, name }]
GET /admin/discovery/desk/organizations  → [{ id, name }]
GET /admin/discovery/desk/departments    → [{ id, name, isDefault }]
GET /admin/discovery/llm/models          → [{ id, name, supportsStructuredOutputs }]
```

Το `mail/accounts` (πάνω στο `GET /api/accounts` του Zoho) υπάρχει επειδή το
`zohoMailAccountId` είναι `required` ρύθμιση: χωρίς αυτό θα ήταν το μοναδικό
υποχρεωτικό ID που ο χρήστης πρέπει ακόμη να βρει με script — δηλαδή ακριβώς ο
πόνος που το task υπάρχει για να λύσει. Ο `ZohoMailClient` αποκτά
`listAccounts()`, και **άλλαξε** το `control.type` του `zohoMailAccountId` σε
`account-select` στο `settings.schema.ts`.

Τα folders εξαρτώνται από τον λογαριασμό: δέξου προαιρετικό `?accountId=` όπως
τα departments δέχονται `?orgId=`.

Τέσσερα σημεία:

- **Τα models επιστρέφονται όλα, με σημαία** — όχι φιλτραρισμένα. Το UI δείχνει
  τα ασύμβατα απενεργοποιημένα με εξήγηση· ένα μοντέλο που απλώς λείπει από τη
  λίστα διαβάζεται ως σφάλμα του συστήματος. Ο έλεγχος του D10 γίνεται έτσι
  ορατός **πριν** την επιλογή, αντί για crash μετά.
- **Τα departments αφορούν το ενεργό org.** Δέξου προαιρετικό `?orgId=` ώστε το
  UI να δείχνει departments καθώς ο χρήστης αλλάζει org, πριν σωθεί τίποτα.
- **Cache 60''** ανά endpoint. Ο λογαριασμός έχει 227 φακέλους (D15) και το
  UI θα ζητά τη λίστα σε κάθε άνοιγμα της φόρμας.

Αν λείπουν τα credentials ή η κλήση αποτύχει: `502` με σαφή αιτία, **ποτέ**
κενή λίστα. Κενή λίστα σημαίνει «δεν υπάρχουν φάκελοι» και στέλνει τον χρήστη
να ψάχνει λάθος πράγμα.

### 4. Επεκτάσεις των clients

Ο `ZohoDeskClient` αποκτά `listOrganizations()` και `listDepartments(orgId?)`,
ο `OpenRouterClient` αποκτά `listModels()`. Παραμένουν **χαζοί HTTP wrappers**
κατά το `ARCHITECTURE.md` — καμία λογική φιλτραρίσματος μέσα τους· η σημαία
`supportsStructuredOutputs` υπολογίζεται στον controller.

Η λογική υπάρχει ήδη στο `scripts/zoho-discover.mjs` — δες την ως αναφορά για
τα σχήματα απάντησης, ιδίως τα ονόματα πεδίων που **διαφέρουν** από την
τεκμηρίωση του Zoho.

### 5. Το script δεν καταργείται

Το `zoho-discover.mjs` μένει: δουλεύει χωρίς να τρέχει η εφαρμογή, κάνει την
ανταλλαγή `--exchange-code` (τα secrets είναι εκτός βάσης — D17), δημιουργεί
φακέλους (D15) και κάνει `--diff` demo/production (D14). Καμία αλλαγή σε αυτό
το task.

## Acceptance

- E2E: `PUT` με άκυρο τύπο → `400` με το όνομα του πεδίου.
- E2E: `PUT` με ανύπαρκτο folder ID → `422`, `FOLDER_NOT_FOUND`, και **καμία
  εγγραφή στη βάση** (το επόμενο `GET` δίνει τις παλιές τιμές).
- E2E: `PUT` με μοντέλο χωρίς `structured_outputs` → `422`,
  `MODEL_UNSUPPORTED`.
- E2E: `PUT` με ξεπερασμένο `expectedVersion` → `409`.
- E2E: επιτυχές `PUT` → το `GET` δείχνει νέες τιμές, αυξημένο `version`,
  `resolvedFrom: 'db'`, και το `history` έχει την εγγραφή.
- E2E: όλα τα endpoints χωρίς bearer → `401`.
- E2E: αρύθμιστο σύστημα → τα `/admin/*` απαντούν κανονικά (D18).
- Test: αποτυχία Zoho στο discovery → `502`, όχι κενή λίστα.
- Test: το `PUT` που αλλάζει org **και** department επικυρώνει το department
  ως προς το **νέο** org.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην εκθέσεις **κανένα** bootstrap secret μέσω API — ούτε masked. Δεν είναι
  στη βάση και δεν είναι δουλειά αυτού του API (D17).
- Μη γράψεις ρυθμίσεις που δεν πέρασαν και τα τρία βήματα validation.
- Μη φιλτράρεις τα ασύμβατα μοντέλα έξω από τη λίστα.
- Μη βάλεις business logic στους Zoho clients.
- Μη γράψεις UI — άλλη φάση, χωριστό repo/package.
