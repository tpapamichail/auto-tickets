# T66 — UI: λίστα κανόνων τακτοποίησης στη φόρμα ρυθμίσεων

    Status: done
    Phase: 13
    depends_on: T63
    blocks: T67

## Στόχος

Η φόρμα ρυθμίσεων αποκτά control για το `zohoMailSkippedRules` (T63): λίστα
κανόνων με πεδία key/label/description, επιλογή disposition, φάκελο/ετικέτα
από τις λίστες discovery, και διακόπτη «σήμανση ως διαβασμένο». Το ιστορικό
ρυθμίσεων δείχνει τη νέα ρύθμιση στα ελληνικά.

Διάβασε πρώτα το D28 στο `plan/DECISIONS.md`. Πρότυπο υλοποίησης: το
`DepartmentMappingList.vue` (λίστα αντικειμένων) και ο τρόπος που τα
`folder-select`/`label-select` controls παίρνουν τις επιλογές discovery στο
`SettingControl.vue`.

## Αρχεία

- `apps/web/app/components/settings/SkippedRuleList.vue` + `.spec.ts` (νέα)
- `apps/web/app/components/settings/SettingControl.vue` + `.spec.ts`
  (δρομολόγηση του νέου control type)
- `apps/web/app/components/settings/HistoryDiff.vue` + `.spec.ts` **μόνο**
  αν χρειάζεται για την ελληνική απόδοση της νέας ρύθμισης (μοτίβο T54)
- ό,τι store/util χρειάζεται δρομολόγηση του νέου τύπου — δες πώς έμαθε το
  UI το `department-mapping-list`

**Μην αγγίξεις** `apps/api/` και `packages/shared/` — οι τύποι έρχονται
έτοιμοι από το T63.

## Τι να κάνεις

### 1. `SkippedRuleList.vue`

Λίστα γραμμών, προσθήκη/αφαίρεση, στο μοτίβο του `DepartmentMappingList`:

- `key` (κείμενο), `label` (κείμενο), `description` (κείμενο — εξήγησε στο
  help ότι πάνω της πατά το ταίριασμα του μοντέλου).
- `disposition`: οι ίδιες τρεις επιλογές του D24 με τα ίδια ελληνικά labels
  (`DISPOSITION_OPTIONS` αν ταξιδεύουν στο schema της φόρμας, αλλιώς ίδιο
  λεξιλόγιο με το υπάρχον choice control).
- `folderId`: ορατό/ενεργό όταν το disposition είναι `move`/`both` — ίδια
  λίστα επιλογών με το υπάρχον `folder-select`.
- `labelId`: ορατό/ενεργό όταν `label`/`both` — ίδια λίστα με το
  `label-select`. Η λίστα ετικετών μπορεί να αποτυγχάνει όσο λείπει το
  scope (γνωστό blocker)· η συμπεριφορά σφάλματος πρέπει να είναι ίδια με
  του υπάρχοντος `label-select`, με δυνατότητα χειροκίνητης επικόλλησης id.
- `markAsRead`: διακόπτης με ελληνικό label («Σήμανση ως διαβασμένο»).

Το validation είναι του zod στο API (T63) — το UI δείχνει τα 422 σφάλματα
στο σωστό σημείο όπως κάνει ήδη η φόρμα, χωρίς δικό του δεύτερο validation.

### 2. Δρομολόγηση

`SettingControl.vue`: ο τύπος `skipped-rule-list` αποδίδει το νέο
component, με ό,τι props χρειάζονται οι λίστες discovery (φάκελοι,
ετικέτες) — δες πώς φτάνουν σήμερα στα `folder-select`/`label-select`.

### 3. Ιστορικό στα ελληνικά

Μεταβολή της λίστας κανόνων στο ιστορικό ρυθμίσεων πρέπει να διαβάζεται
(μοτίβο T54): τουλάχιστον όνομα ρύθμισης στα ελληνικά και ευανάγνωστη
απόδοση της τιμής — όχι ωμό JSON χωρίς καμία επεξεργασία, αν το υπάρχον
`HistoryDiff` κάνει κάτι καλύτερο για το `department-mapping-list`
ακολούθησε το ίδιο.

## Acceptance

- Test: render με κενή λίστα → κατάσταση «κανένας κανόνας», κουμπί
  προσθήκης.
- Test: προσθήκη κανόνα παράγει γραμμή με defaults (`markAsRead: false`)
  και το emit της φόρμας κουβαλά τη σωστή δομή `SkippedRule[]`.
- Test: αλλαγή disposition εναλλάσσει ποια πεδία στόχου είναι
  ορατά/ενεργά (`move` → φάκελος, `label` → ετικέτα, `both` → και τα δύο).
- Test: αφαίρεση γραμμής.
- Test: το `SettingControl` δρομολογεί το `skipped-rule-list` στο νέο
  component.
- Test: το ιστορικό δείχνει τη ρύθμιση με ελληνικό όνομα.
- `pnpm test:web`, `pnpm typecheck`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην γράψεις validation λογική στο UI (πέρα από ό,τι κάνει ήδη η φόρμα με
  τα 422 του API).
- Μην καλέσεις Zoho απευθείας — μόνο τα υπάρχοντα discovery endpoints μέσω
  του proxy (D23).
- Μην αγγίξεις τη σελίδα triage/history πέρα από την απόδοση της νέας
  ρύθμισης στο ιστορικό ρυθμίσεων.
- Μην προσθέσεις drag-and-drop/αναδιάταξη — η σειρά των κανόνων δεν έχει
  σημασιολογία (το ταίριασμα το κάνει το μοντέλο, όχι first-match).
