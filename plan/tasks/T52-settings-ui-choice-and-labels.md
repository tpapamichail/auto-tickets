# T52 — UI: control κλειστών επιλογών και λίστα ετικετών

    Status: done
    Phase: 11
    depends_on: T49, T50
    blocks: T53

## Στόχος

Η φόρμα ρυθμίσεων αποδίδει τα δύο νέα είδη control: `choice` (move / label /
both) και `label-select` (λίστα ετικετών από το discovery).

## Αρχεία

- `apps/web/app/stores/discovery.ts` + `.spec.ts`
- `apps/web/app/components/settings/SettingControl.vue` + `.spec.ts`
- `apps/web/app/components/settings/SettingsGroup.vue` + `.spec.ts`
- `apps/web/app/utils/format-setting-value.ts` + `.spec.ts` (αν χρειαστεί)

**Μην αγγίξεις** το `apps/api` ή το `packages/shared` — οι τύποι έρχονται
έτοιμοι από τα T49/T50.

## Τι να κάνεις

### 1. `label-select` — σχεδόν τζάμπα

Το select branch του `SettingControl.vue` (`:165-192`) είναι **ένα και
γενικό**: δουλεύει για κάθε control type που το `discoverySourceOf`
αναγνωρίζει. Χρειάζονται μόνο:

- νέα τιμή `'mailLabels'` στο `DiscoverySource` (`stores/discovery.ts:18-23`),
- νέα εγγραφή στο `SOURCES` (`:95-189`) στο μοτίβο του `mailFolders`: path
  `/api/admin/discovery/mail/labels`, `param: 'accountId'`, `map` σε
  `{ value: id, label: name }`,
- νέο case στο `discoverySourceOf` (`:192-209`),
- ο γονέας της παραμέτρου στο `paramOf` του `SettingsGroup.vue` (`:51-59`):
  `mailLabels` → `values.zohoMailAccountId`, όπως και οι φάκελοι.

### 2. `choice` — χρειάζεται δικό του branch

Το `choice` **δεν** είναι discovery source: οι επιλογές έρχονται μέσα στο
control (`control.options`), όχι από το δίκτυο. Χωρίς δικό του branch θα
έπεφτε στο τελικό `UInput` και ο χρήστης θα πληκτρολογούσε `move` με το
χέρι.

Βάλε το branch **πριν** το γενικό select, με `USelectMenu` πάνω στο
`control.options` — χωρίς κατάσταση φόρτωσης, χωρίς κουμπί refresh, χωρίς
μήνυμα σφάλματος discovery: τίποτα από αυτά δεν έχει νόημα για στατική λίστα.

### 3. Το μήνυμα όταν λείπει το scope

Όταν το `mail/labels` απαντά `502` (D24: λείπει scope μέχρι να ανανεωθεί το
token), ο χρήστης βλέπει το υπάρχον fallback: ελεύθερο `UInput` + το μήνυμα
σφάλματος του discovery (`:207-213`). **Αυτό είναι το σωστό** — μπορεί να
επικολλήσει id που ξέρει και να συνεχίσει. Μην το κρύψεις και μην
απενεργοποιήσεις το πεδίο.

Βεβαιώσου μόνο ότι το μήνυμα λέει κάτι που βοηθά: αν η υπάρχουσα διατύπωση
είναι γενική («η λίστα δεν φορτώθηκε»), δεν πειράζει — το αίτιο φαίνεται στο
σφάλμα του API. Μην εφεύρεις ειδικό χειρισμό για το 401/scope στο UI.

## Acceptance

- Test ότι το `discoverySourceOf('label-select')` δίνει `'mailLabels'`.
- Test ότι το `label-select` αποδίδεται ως select όταν υπάρχει λίστα.
- Test ότι το `label-select` πέφτει σε `UInput` με μήνυμα όταν το discovery
  αποτύχει, και ότι η τιμή που πληκτρολογεί ο χρήστης **αποθηκεύεται**.
- Test ότι το `choice` αποδίδεται ως select με **ακριβώς** τις επιλογές του
  `control.options`, και ότι **δεν** καλεί το discovery store.
- Test ότι επιλογή στο `choice` ενημερώνει το draft (`v-model`).
- Test ότι οι ετικέτες ζητούνται με το `accountId` του τρέχοντος draft, και
  ότι χωρίς λογαριασμό **δεν** γίνεται κλήση (υπάρχων guard, `:270-272`).
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Μην αντιγράψεις το select branch για το `choice`· ένα ξεχωριστό, απλό
  branch είναι λιγότερος κώδικας από ένα γενικευμένο που εξυπηρετεί δύο
  ασύμβατες περιπτώσεις.
- Μην κάνεις το `choice` να δείχνει τις ωμές τιμές (`move`, `both`). Ο
  χρήστης βλέπει τα `label` του κάθε option.
- Μην προσθέσεις λογική «κρύψε το πεδίο φακέλου όταν το disposition είναι
  label». Είναι εύλογο, αλλά είναι **νέα** συμπεριφορά φόρμας με δικά της
  ερωτήματα (τι γίνεται με τιμή που ήδη υπάρχει, τι δείχνει το ιστορικό) —
  αν τη θέλουμε, θα γίνει με ρητή απόφαση.
- Μην αγγίξεις τη σελίδα ιστορικού ή το triage explorer.
