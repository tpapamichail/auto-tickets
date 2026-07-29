# T50 — Ρυθμίσεις: disposition ανά απόφαση και ετικέτες

    Status: todo
    Phase: 11
    depends_on: —
    blocks: T51, T52

## Στόχος

Έξι νέες ρυθμίσεις (τρία disposition, τρία label id), ένας νέος τύπου
control για κλειστό σύνολο τιμών, και η **μετακόμιση του ελέγχου των
φακέλων** από στατικό `required: true` σε σημασιολογικό έλεγχο ανά
disposition — στο readiness gate και στο PUT.

Υλοποιεί το D24. Δεν αγγίζει pipeline (T51), client (T49) ή UI (T52).

## Το πρόβλημα που λύνει

Το D24 λέει «φάκελος **ή** ετικέτα, ανά απόφαση». Άρα ο φάκελος `Review`
είναι υποχρεωτικός μόνο όταν το `zohoMailReviewDisposition` τον χρησιμοποιεί.

Το `required: true` **δεν μπορεί** να το εκφράσει αυτό: δεν είναι σημαία,
είναι type-level εγγύηση — `REQUIRED_SETTINGS` → `RequiredSettingKey`
(`settings.types.ts:37-41`) → `ConfiguredSettingsSnapshot`. Ένα «required αν»
θα σήμαινε δυναμικούς τύπους.

Η λύση: τα τρία folder settings γίνονται `required: false` και ο έλεγχος
γίνεται σημασιολογικός. **Καμία εγγύηση δεν χαλαρώνει** — απλώς αλλάζει
σημείο επιβολής, από τον compiler στο gate που ούτως ή άλλως σταματά τον
poller (D18).

## Αρχεία

- `packages/shared/src/settings.ts` (νέος control type, 6 νέα `SettingKey`)
- `packages/shared/src/admin.ts` (νέος `ReadinessProblemCode`)
- `apps/api/src/config/settings.schema.ts`
- `apps/api/src/config/settings.schema.spec.ts`
- `apps/api/src/config/settings.types.ts` (helper «τι απαιτεί το disposition»)
- `apps/api/src/config/settings.types.spec.ts`
- `apps/api/src/config/readiness.service.ts` + `.spec.ts`
- `apps/api/src/admin/settings.controller.ts` + `.spec.ts`
- `apps/api/test/settings.e2e-spec.ts`
- `apps/api/test/e2e/unconfigured.e2e-spec.ts`

**Μην αγγίξεις** `src/processing/`, `src/zoho/`, `apps/web/`.

## Τι να κάνεις

### 1. Νέος control type για κλειστό σύνολο

Σήμερα δεν υπάρχει enum control: τα πέντε `*-select` είναι «τιμή από
δυναμική λίστα discovery», όχι σταθερές επιλογές. Στο
`packages/shared/src/settings.ts`, στο μοτίβο του `NumberControl` (οι
παράμετροι ταξιδεύουν στο UI μαζί με τον τύπο):

```ts
/** Κλειστό σύνολο τιμών — οι επιλογές ταξιδεύουν στο UI με τον τύπο. */
export interface ChoiceControl {
  type: 'choice';
  options: readonly { readonly value: string; readonly label: string }[];
}

export type SettingControl = NumberControl | ChoiceControl | SimpleControl;
```

Πρόσθεσε επίσης `'label-select'` στο union του `SimpleControl`.

### 2. Τα έξι settings

Στην ομάδα `zohoMail`, δίπλα στα υπάρχοντα:

```ts
zohoMailReviewDisposition: {
  schema: disposition(),            // νέος helper, δες παρακάτω
  env: 'ZOHO_MAIL_REVIEW_DISPOSITION',
  group: 'zohoMail',
  control: { type: 'choice', options: DISPOSITION_OPTIONS },
  label: 'Τι γίνεται με όσα χρειάζονται έλεγχο',
  help: 'Μετακίνηση σε φάκελο, ετικέτα στη θέση του, ή και τα δύο.',
  required: false,
  restartRequired: false,
},
zohoMailReviewLabelId: {
  schema: optionalString(),         // ίδιο μοτίβο με τα υπόλοιπα optional
  env: 'ZOHO_MAIL_REVIEW_LABEL_ID',
  group: 'zohoMail',
  control: { type: 'label-select' },
  label: 'Ετικέτα ανθρώπινου ελέγχου',
  required: false,
  restartRequired: false,
},
```

και τα αντίστοιχα ζεύγη για `Ticketed` και `Skipped`.

```ts
export const DISPOSITIONS = ['move', 'label', 'both'] as const;
export type Disposition = (typeof DISPOSITIONS)[number];
const disposition = () => z.enum(DISPOSITIONS).default('move');
```

**Το default `'move'` είναι το κλειδί της μετάβασης**: κάθε υπάρχον
περιβάλλον συμπεριφέρεται ακριβώς όπως πριν, χωρίς καμία ενέργεια. Το
feature είναι opt-in (ίδιο μοτίβο με το `zohoDeskDepartments` του T37).

Το `Disposition` πρέπει να είναι διαθέσιμο και στο `packages/shared` — το
χρειάζεται το UI (T52). Όρισέ το εκεί και κάνε import, ή κατοχύρωσε την
ταυτότητα με compile-time assertion, όπως ήδη γίνεται για το `SettingKey`
(`settings.schema.ts:600-602`).

### 3. Τα τρία folder settings γίνονται `required: false`

Μόνο τα **τρία προορισμού**. Το `zohoMailInboxFolderId` μένει
`required: true`: ο poller δεν έχει τι να σαρώσει χωρίς αυτό, και καμία
ρύθμιση disposition δεν το αφορά.

Το help κείμενό τους πρέπει να πει τη νέα αλήθεια — «χρησιμοποιείται όταν το
αντίστοιχο disposition είναι `move` ή `both`».

### 4. Ο helper «τι απαιτεί το disposition»

Στο `settings.types.ts`, δίπλα στο `missingRequiredKeys()`. Μία συνάρτηση,
μία πηγή αλήθειας — την καλούν και το readiness και το PUT:

```ts
/** Τα κλειδιά που λείπουν για να εκτελεστεί η έκβαση όπως ζητήθηκε. */
export function missingDispositionTargets(
  values: Partial<SettingsValues>,
): readonly { outcome: 'review'|'ticketed'|'skipped'; key: SettingKey }[]
```

Κανόνες:
- `move` → απαιτεί το `*FolderId`.
- `label` → απαιτεί το `*LabelId`.
- `both` → απαιτεί **και τα δύο** (δύο εγγραφές αν λείπουν και τα δύο).
- Κενό ή whitespace string μετρά ως **απόν** — ίδια σύμβαση με το
  `folderId()` του act stage, όπου κενό id δεν στέλνεται ποτέ στο Zoho.

### 5. Readiness: νέο βήμα, νέος κωδικός

Νέος `ReadinessProblemCode`: `'DISPOSITION_TARGET_MISSING'`.

Στο `collect()` (`readiness.service.ts:184-207`) μπαίνει **μετά** τον έλεγχο
υποχρεωτικών και **πριν** τον έλεγχο φακέλων: χωρίς προορισμό δεν έχει νόημα
να ρωτήσουμε το Zoho αν υπάρχει ο φάκελος. Το μήνυμα λέει **ποια έκβαση** και
**τι** της λείπει — «λείπει φάκελος» πάνω σε τρεις εκβάσεις δεν βοηθά κανέναν.

Στο `checkFolders()`: ο έλεγχος περνά πλέον **μόνο τους φακέλους που
χρησιμοποιούνται**. Το `verifyFolders` του client δέχεται σήμερα σταθερό
σχήμα με τα τέσσερα κλειδιά (`MailFolderSettings`,
`zoho-mail.client.ts:50-54`) και φιλτράρει με το `MAIL_FOLDER_SETTING_KEYS`.
Άλλαξέ το ώστε να ελέγχει **όσα κλειδιά του δοθούν** — το inbox πάντα, τους
προορισμούς μόνο όταν κάποιο disposition τους ζητά. Ένα ρυθμισμένο folder id
που **δεν** χρησιμοποιείται δεν πρέπει να κρατά το gate κλειστό επειδή
έσβησε κάποιος τον φάκελο.

### 6. PUT validation

Στο `settings.controller.ts`:
- Πρόσθεσε τα έξι νέα κλειδιά στο `FOLDER_RELATED_KEYS` (μετονόμασέ το αν
  δεν περιγράφει πια το περιεχόμενό του) — αλλαγή disposition **πρέπει** να
  ξαναελέγχει, αλλιώς ένα PUT που γυρίζει σε `label` χωρίς ετικέτα περνά.
- Νέος έλεγχος στο μοτίβο του `checkDepartment` (`:324-378`): το υποψήφιο
  snapshot έχει για κάθε έκβαση ό,τι ζητά το disposition της; Αν όχι → `422`
  με `DISPOSITION_TARGET_MISSING` και το **όνομα του πεδίου** που λείπει,
  ώστε το UI να το δείξει στο σωστό control.
- Το D19 μένει σε ισχύ: μπλοκάρει μόνο το **βέβαιο** όχι. Το «λείπει τιμή»
  είναι βέβαιο (τοπικός έλεγχος, καμία κλήση) — άρα μπλοκάρει. Το
  «unreachable Zoho» δεν είναι — άρα δεν μπλοκάρει, όπως και σήμερα.

## Acceptance

- Test ότι η απουσία του κλειδιού disposition δίνει `'move'`, όχι
  `undefined`, και ότι ρητό `'label'` δεν πέφτει σιωπηλά στο default (μοτίβο
  `hasOwn` του T34).
- Test ότι άκυρη τιμή disposition απορρίπτεται με ελληνικό μήνυμα.
- Test ότι τα τρία folder settings **δεν** είναι πια στο `REQUIRED_SETTINGS`,
  και ότι το `zohoMailInboxFolderId` **είναι**.
- Test του `missingDispositionTargets` για κάθε συνδυασμό: `move` χωρίς
  φάκελο, `label` χωρίς ετικέτα, `both` με ένα από τα δύο, `both` χωρίς
  κανένα (δύο εγγραφές), και κενό/whitespace string ως απόν.
- Test readiness: `label` χωρίς ετικέτα → `DISPOSITION_TARGET_MISSING`, και
  το μήνυμα ονομάζει την έκβαση.
- Test readiness: `label` **χωρίς** ρυθμισμένο folder id → **έτοιμο**. Αυτό
  είναι το test που αποδεικνύει ότι το feature δουλεύει· πρέπει να αποτύχει
  αν κάποιος αφήσει το `required: true`.
- Test readiness: `move` με φάκελο που δεν υπάρχει στον λογαριασμό →
  `FOLDER_NOT_FOUND` όπως πριν (καμία οπισθοδρόμηση του D15).
- Test ότι το `verifyFolders` **δεν** ρωτά για φάκελο έκβασης που είναι σε
  `label`.
- Test PUT: αλλαγή σε `label` χωρίς ετικέτα → `422`, και **τίποτα δεν
  γράφτηκε** (μοτίβο `settings.e2e-spec.ts:299-360`).
- Test PUT: αλλαγή **μόνο** του disposition ενεργοποιεί τον έλεγχο.
- E2E: πλήρης ρύθμιση σε `label` περνά, `GET` την επιστρέφει, το ιστορικό
  γράφει τη μεταβολή.
- `pnpm test`, `pnpm test:e2e`, `pnpm typecheck`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην κάνεις το `zohoMailInboxFolderId` optional.
- Μην αλλάξεις τη default συμπεριφορά: χωρίς ρητή ρύθμιση, **όλα** μένουν
  `move`. Κανένα υπάρχον περιβάλλον δεν αλλάζει συμπεριφορά μετά από deploy.
- Μην προσπαθήσεις να κάνεις το `required` δυναμικό ή να προσθέσεις
  `requiredIf` στο `SettingDefinition` — αυτό ακριβώς αποφεύγει το D24.
- Μην προσθέσεις readiness έλεγχο ότι η **ετικέτα υπάρχει** στον λογαριασμό.
  Το scope για την ανάγνωση λείπει (D24) και ένα gate που κλείνει επειδή δεν
  μπορούμε να ρωτήσουμε είναι χειρότερο από κανένα gate. Ο έλεγχος ύπαρξης
  ετικέτας θα προστεθεί όταν υπάρξει το scope.
- Μην αγγίξεις το `act.stage.ts` — T51.
