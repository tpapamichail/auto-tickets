# T75 — Ρύθμιση αντιστοίχισης προτεραιοτήτων

    Status: todo
    Phase: 15
    depends_on: —
    blocks: T76, T77, T78, T79

## Στόχος

Ο διαχειριστής ορίζει **δυναμική λίστα προτεραιοτήτων**, καθεμία αντιστοιχισμένη
σε μια τιμή του picklist `priority` του Zoho Desk. Πάνω σε αυτή τη λίστα θα
χτίσει το T77 το enum που βλέπει το LLM και το T78 τη μετάφραση προς το Desk.

Αυτό το task **δεν** αγγίζει classification, pipeline, ούτε Zoho clients — μόνο
τον shared τύπο και τις ρυθμίσεις. Το ζωντανό validation είναι δουλειά του T76.

## Το πρόβλημα που λύνει

Διάβασε **D31** στο `plan/DECISIONS.md`. Περίληψη: το D13 κλείδωσε το `priority`
σε `Normal | Medium | High` επειδή αυτό δέχεται το picklist του demo org. Το
`priority` όμως είναι picklist που κάθε οργανισμός παραμετροποιεί — και η
μετάβαση demo → production (D14) είναι ακριβώς η στιγμή που αλλάζει το org.

Ίδιο μοτίβο με D20 (τμήματα) και D28 (κανόνες τακτοποίησης): η λίστα είναι
δεδομένα, όχι κώδικας.

## Αρχεία

- `packages/shared/src/settings.ts` (νέος τύπος `PriorityMapping`, νέο control type)
- `packages/shared/src/index.ts` αν χρειάζεται re-export
- `apps/api/src/config/settings.schema.ts` (νέος helper, νέο setting)
- `apps/api/src/config/settings.schema.spec.ts`
- `apps/api/test/settings.e2e-spec.ts`

**Μην αγγίξεις** τίποτα κάτω από `apps/api/src/classification/`,
`apps/api/src/processing/`, `apps/api/src/zoho/`, `apps/api/src/admin/` ή
`apps/web/` — είναι δουλειά των T76–T79.

## Τι να κάνεις

### 1. Ο shared τύπος

Στο `packages/shared/src/settings.ts`, δίπλα στο `DepartmentMapping` και με το
ίδιο ύφος σχολίων:

```ts
export interface PriorityMapping {
  /** Σταθερό slug — αυτό βλέπει το LLM, ποτέ την τιμή του Desk. */
  readonly key: string;
  /** Ανθρώπινο όνομα για το UI. */
  readonly label: string;
  /** Πότε επιλέγεται αυτή η προτεραιότητα — πάει αυτούσια στο prompt. */
  readonly description: string;
  /** Η τιμή του picklist `priority` στο Zoho Desk, αυτούσια. */
  readonly zohoPriority: string;
}
```

Πρόσθεσε `'priority-mapping-list'` στο union του `SimpleControl`.

### 2. Ο zod helper

Στο `settings.schema.ts`, στο μοτίβο του υπάρχοντος `departmentMapping()` /
`departmentMappingList()` — διάβασέ τα και ακολούθησέ τα, μαζί με τα ελληνικά
μηνύματα σφάλματος:

- `key`: `/^[a-z][a-z0-9_-]*$/`, ≤ 32 χαρακτήρες. Πεζά και σταθερά — είναι τιμή
  enum που ταξιδεύει προς το μοντέλο και γράφεται στο audit.
- `label`: 1–60 χαρακτήρες.
- `description`: 1–200 χαρακτήρες, **υποχρεωτική**. Χωρίς περιγραφή το μοντέλο
  δεν έχει βάση να διαλέξει· ένα `key` σαν `p2` δεν λέει τίποτα σε κανέναν.
- `zohoPriority`: μη κενό string, ≤ 60 χαρακτήρες. **Ελεύθερο κείμενο** — δεν
  ξέρουμε τι picklist έχει το org του πελάτη. Ο έλεγχος «ανήκει στο picklist»
  είναι ζωντανός και ζει στο T76.
- Η λίστα: `.max(10)`, `.default([])`, `.refine()` ότι τα `key` είναι μοναδικά.
- Δύο `key` που δείχνουν στην **ίδια** τιμή του Desk **επιτρέπονται** — ίδια
  αιτιολογία με τα τμήματα (δύο σημασιολογικές κατηγορίες, ένα σκαλί).

### 3. Το setting

```ts
zohoDeskPriorities: {
  schema: priorityMappingList(),
  env: 'ZOHO_DESK_PRIORITIES',
  group: 'zohoDesk',
  control: { type: 'priority-mapping-list' },
  label: 'Αντιστοίχιση προτεραιοτήτων',
  help: 'Τα σκαλιά προτεραιότητας που κρίνει το μοντέλο και η τιμή καθενός '
      + 'στο picklist του Zoho Desk. Κενή λίστα σημαίνει Normal, Medium, High '
      + 'όπως τα δέχεται το Desk χωρίς μετάφραση (D13).',
  required: false,
  restartRequired: false,
}
```

**`required: false` και default `[]` — αυτό είναι το κλειδί της μετάβασης
(D31).** Κενή λίστα σημαίνει «όπως πριν»: το μοντέλο βλέπει το
`CLASSIFICATION_PRIORITIES` του D13 και το `act` στέλνει την τιμή αυτούσια.

### 4. `coerceEnvValue`

Το env δίνει πάντα strings. Το `coerceEnvValue()` έχει ήδη case για λίστα
αντικειμένων από το T37 (`JSON.parse`) — επιβεβαίωσε με test ότι καλύπτει και
το νέο control type, και ότι άκυρο JSON **αγνοείται με warn** αντί να ρίξει την
εφαρμογή. Αν το case είναι δεμένο με συγκεκριμένο control type, επέκτεινέ το.

## Acceptance

- Test ότι έγκυρη λίστα τριών προτεραιοτήτων περνά το zod schema.
- Test ότι διπλό `key` απορρίπτεται με ελληνικό μήνυμα.
- Test ότι κενή `description` απορρίπτεται.
- Test ότι κενό `zohoPriority` απορρίπτεται.
- Test ότι άκυρη μορφή `key` (κεφαλαία, κενά, αρχικό ψηφίο) απορρίπτεται.
- Test ότι δύο `key` με το ίδιο `zohoPriority` **γίνονται δεκτά**.
- Test ότι η **απουσία** του κλειδιού δίνει `[]`, όχι `undefined`, και ότι ρητό
  `[]` δεν πέφτει σιωπηλά στο env/default (το `hasOwn` μοτίβο του T34).
- Test ότι το `ZOHO_DESK_PRIORITIES` με έγκυρο JSON διαβάζεται από env, και ότι
  άκυρο JSON αγνοείται με warn αντί για crash.
- E2E: PUT της λίστας, GET την επιστρέφει αυτούσια, το ιστορικό γράφει τη
  μεταβολή με `from`/`to` ως πραγματικά arrays.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην κάνεις το `zohoDeskPriorities` `required: true` — θα έκανε UNCONFIGURED
  κάθε υπάρχον περιβάλλον στο πρώτο boot.
- Μην περιορίσεις το `zohoPriority` σε enum τιμών. Ολόκληρο το task υπάρχει
  επειδή δεν ξέρουμε το picklist του άλλου org (D31).
- Μην προσθέσεις `zohoDeskDefaultPriority`. Το D31 απορρίπτει ρητά το fallback:
  ασυμφωνία σημαίνει `NEEDS_REVIEW`, όχι μαντεψιά.
- Μην προσθέσεις `llmPriorityConfidenceThreshold` — το D31 εξηγεί γιατί το
  `priority` δεν παίρνει confidence.
- Μην προσθέσεις readiness check. Ο έλεγχος ζει στο PUT (D18/D19), T76.
- Μην αγγίξεις το `classification.schema.ts` ή το `act.stage.ts`.
