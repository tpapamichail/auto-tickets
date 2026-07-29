# T37 — Ρύθμιση αντιστοίχισης τμημάτων

    Status: todo
    Phase: 9
    depends_on: T28, T31
    blocks: T38, T39

## Στόχος

Ο διαχειριστής ορίζει **δυναμική λίστα τμημάτων** της εταιρείας, καθένα
αντιστοιχισμένο σε ένα Zoho Desk department. Πάνω σε αυτή τη λίστα θα χτίσει
το T38 το enum που βλέπει το LLM και το T39 τη δρομολόγηση του ticket.

Αυτό το task **δεν** αγγίζει classification ούτε pipeline — μόνο ρυθμίσεις,
επικύρωση και admin API.

## Το πρόβλημα που λύνει

Η D3 έκλεισε το `department` έξω από το LLM schema γιατί υπήρχε ένα μόνο
τμήμα: «ένα enum μιας τιμής δεν είναι απόφαση, είναι θόρυβος». Η ίδια η D3
προέβλεπε την επιστροφή του όταν προστεθεί δεύτερο. Η εταιρεία έχει πλέον
πωλήσεις **και** τεχνικό τμήμα, και τα tickets καταλήγουν όλα στο ένα.

Η λίστα είναι δεδομένα, όχι κώδικας: τα τμήματα αλλάζουν χωρίς deploy.

## Αρχεία

- `src/config/settings.schema.ts` (νέο setting, νέος control type, νέος helper)
- `src/config/settings.schema.spec.ts`
- `src/admin/settings.controller.ts` (επέκταση `checkDepartment`)
- `src/admin/settings.controller.spec.ts`
- `test/settings.e2e-spec.ts`

**Μην αγγίξεις** τίποτα κάτω από `src/classification/`, `src/processing/`
ή `src/persistence/` — είναι δουλειά άλλων tasks, ή δεν χρειάζεται αλλαγή.

## Τι να κάνεις

### 1. Νέος τύπος ρύθμισης: λίστα αντικειμένων

Σήμερα το `settings.schema.ts` ξέρει μόνο scalars και `string-list`. Χρειάζεται
helper στο μοτίβο του υπάρχοντος `stringList()`:

```ts
export interface DepartmentMapping {
  /** Σταθερό slug — αυτό βλέπει το LLM, ποτέ το Zoho ID. */
  readonly key: string;
  /** Ανθρώπινο όνομα για το UI. */
  readonly label: string;
  /** Πότε επιλέγεται αυτό το τμήμα — πάει αυτούσιο στο prompt. */
  readonly description: string;
  /** Το ID του department στο Zoho Desk. */
  readonly zohoDepartmentId: string;
}
```

Κανόνες επικύρωσης (zod):

- `key`: `/^[a-z][a-z0-9_-]*$/`, ≤ 32 χαρακτήρες. Πεζά και σταθερά — είναι
  τιμή enum που ταξιδεύει προς το μοντέλο και γράφεται στο audit.
- `label`: 1–60 χαρακτήρες.
- `description`: 1–200 χαρακτήρες, **υποχρεωτική**. Χωρίς περιγραφή το LLM δεν
  έχει βάση να επιλέξει· ένα `key` σαν `dept2` δεν λέει τίποτα σε κανέναν.
- `zohoDepartmentId`: μη κενό string.
- Η λίστα: `.max(20)`, `.default([])`, και `.refine()` ότι τα `key` είναι
  **μοναδικά** — δύο ίδια keys θα έκαναν το enum διφορούμενο.
- Δύο keys που δείχνουν στο **ίδιο** Zoho department επιτρέπονται. Είναι
  σπάνιο αλλά όχι λάθος (π.χ. δύο σημασιολογικές κατηγορίες, ένα ticket queue).

Μηνύματα σφάλματος στα ελληνικά, όπως όλα τα υπόλοιπα του αρχείου.

### 2. Το setting

```ts
zohoDeskDepartments: {
  schema: departmentMappingList(),
  env: 'ZOHO_DESK_DEPARTMENTS',
  group: 'zohoDesk',
  control: { type: 'department-mapping-list' },
  label: 'Αντιστοίχιση τμημάτων',
  help: 'Τα τμήματα της εταιρείας και το Zoho department καθενός. Κενή λίστα '
      + 'σημαίνει ότι κάθε ticket πάει στο προεπιλεγμένο τμήμα.',
  required: false,
  restartRequired: false,
}
```

**`required: false` και default `[]` — αυτό είναι το κλειδί της μετάβασης.**
Κενή λίστα σημαίνει «όπως πριν»: το LLM δεν βλέπει καθόλου πεδίο τμήματος και
το ticket παίρνει το `zohoDeskDefaultDepartmentId`. Το feature είναι opt-in
και κανένα υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά χωρίς ρητή ενέργεια.

Το `zohoDeskDefaultDepartmentId` **μένει ως έχει**, `required: true`. Είναι η
απάντηση στο «πού πάει το ticket όταν δεν υπάρχει αντιστοίχιση».

Πρόσθεσε `'department-mapping-list'` στο union του `SimpleControl`.

### 3. Το κατώφλι βεβαιότητας τμήματος

```ts
llmDepartmentConfidenceThreshold: {
  // number, εύρος 0–1, default 0.7
  env: 'LLM_DEPARTMENT_CONFIDENCE_THRESHOLD',
  group: 'classification',
  required: false,
  restartRequired: false,
}
```

Ίδιο μοτίβο με τα υπάρχοντα `llmSupportConfidenceThreshold` /
`llmNotSupportConfidenceThreshold` — χρησιμοποίησε τον ίδιο helper. Το T38 το
καταναλώνει· εδώ ορίζεται μόνο.

Default `0.7`, χαμηλότερο από το `0.75` του support: η λάθος διαλογή τμήματος
είναι ενοχλητική αλλά διορθώσιμη με ένα κλικ, ενώ το χαμένο ticket όχι.

### 4. `coerceEnvValue` — το env δίνει πάντα strings

Το `coerceEnvValue()` δεν έχει case για λίστα αντικειμένων. Πρόσθεσε ένα που
κάνει `JSON.parse` της τιμής. Άκυρο JSON **δεν** ρίχνει την εφαρμογή — ο
`SettingsService.readEnv()` ήδη πιάνει invalid env values, βγάζει `warn` μία
φορά ανά signature και τα αγνοεί. Επιβεβαίωσε ότι αυτό ισχύει και εδώ με test.

Η ρύθμιση προορίζεται για τη Mongo· το env fallback υπάρχει για ομοιομορφία με
το D17, όχι επειδή περιμένουμε να το χρησιμοποιήσει κανείς.

### 5. Επικύρωση στο PUT — κάθε γραμμή, όχι μόνο η πρώτη

Το `checkDepartment()` (`src/admin/settings.controller.ts`) επικυρώνει σήμερα
ότι το υποψήφιο `zohoDeskDefaultDepartmentId` ανήκει στον οργανισμό, καλώντας
`desk.listDepartments(orgId)` και γυρίζοντας `DEPARTMENT_NOT_IN_ORG` (422).

Επέκτεινέ το ώστε να ελέγχει **κάθε** `zohoDepartmentId` της λίστας με την
**ίδια μία** κλήση `listDepartments` — όχι μία κλήση ανά γραμμή.

- Πρόσθεσε `'zohoDeskDepartments'` στο `DEPARTMENT_RELATED_KEYS`.
- Το μήνυμα σφάλματος λέει **ποιο** `key` έχει το άκυρο ID. Ένα σκέτο
  «department not in org» πάνω σε λίστα 8 γραμμών δεν βοηθά κανέναν.
- Πολλαπλά άκυρα → ανέφερέ τα όλα, όχι μόνο το πρώτο.
- Το D19 μένει σε ισχύ: μπλοκάρει μόνο το **βέβαιο** όχι. Αν το
  `listDepartments` είναι unreachable, γράψε `warn` και άφησε το PUT να περάσει.

## Acceptance

- Test ότι έγκυρη λίστα δύο τμημάτων περνά το zod schema.
- Test ότι διπλό `key` απορρίπτεται με ελληνικό μήνυμα.
- Test ότι κενή `description` απορρίπτεται.
- Test ότι άκυρη μορφή `key` (κεφαλαία, κενά, αρχικό ψηφίο) απορρίπτεται.
- Test ότι η **απουσία** του κλειδιού δίνει `[]`, όχι `undefined` — και ότι
  ρητό `[]` δεν πέφτει σιωπηλά στο env/default (το `hasOwn` μοτίβο του T34).
- Test ότι το `ZOHO_DESK_DEPARTMENTS` με έγκυρο JSON διαβάζεται από env, και ότι
  άκυρο JSON αγνοείται με warn αντί για crash.
- Test ότι PUT με entry που δείχνει σε ανύπαρκτο department → 422
  `DEPARTMENT_NOT_IN_ORG` και το μήνυμα περιέχει το `key`.
- Test ότι PUT με δύο άκυρα entries τα αναφέρει **και τα δύο**.
- Test ότι γίνεται **μία** κλήση `listDepartments` ανεξάρτητα από το μήκος.
- Test ότι αποτυχία δικτύου στο `listDepartments` **δεν** μπλοκάρει το PUT (D19).
- E2E: PUT της λίστας, GET την επιστρέφει αυτούσια, το ιστορικό γράφει τη
  μεταβολή με `from`/`to` ως πραγματικά arrays.
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην κάνεις το `zohoDeskDepartments` `required: true` — θα έκανε UNCONFIGURED
  κάθε υπάρχον περιβάλλον στο πρώτο boot.
- Μην αφαιρέσεις και μην αλλάξεις το `zohoDeskDefaultDepartmentId`.
- Μην προσθέσεις readiness check για τη λίστα. Ο έλεγχος «ανήκει στο org» ζει
  στο PUT, όπου υπάρχει ο άνθρωπος που θα τον διορθώσει (D18/D19) — γι' αυτό
  ακριβώς το `DEPARTMENT_NOT_IN_ORG` δεν παράγεται από το `ReadinessService`.
- Μην αγγίξεις το `classification.schema.ts` ή το `act.stage.ts`.
- Μην κάνεις migration στη Mongo — το `values` είναι `Mixed` και το
  `deepEqual` του repository ήδη συγκρίνει arrays και objects αναδρομικά.
