# T79 — Το UI και η τεκμηρίωση των προτεραιοτήτων

    Status: todo
    Phase: 15
    depends_on: T75, T76, T77, T78
    blocks: —

## Στόχος

Ο χειριστής ορίζει τη λίστα προτεραιοτήτων από τη φόρμα ρυθμίσεων, με τις
τιμές του Desk να έρχονται από το discovery — και η τεκμηρίωση λέει τι άλλαξε.

## Το πρόβλημα που λύνει

Διάβασε **D31**. Το `PriorityMappingList.vue` έχει πρότυπο το
`DepartmentMappingList.vue` (D20/T52) — διάβασέ το πριν γράψεις οτιδήποτε,
μαζί με το `SkippedRuleList.vue` που είναι το ίδιο μοτίβο σε πιο σύνθετη μορφή.

## Αρχεία

- `apps/web/app/components/settings/PriorityMappingList.vue` (+ spec)
- `apps/web/app/components/settings/SettingsGroup.vue` (νέο branch, γραμμή ~51)
- `apps/web/app/components/settings/HistoryDiff.vue` (+ spec)
- `apps/web/app/utils/format-setting-value.ts` (+ spec)
- `plan/ARCHITECTURE.md`, `plan/ADR.md`, `plan/README.md`, `README.md`
- `plan/tasks/T75`–`T78` (Status: done, όταν επιβεβαιωθεί)

## Τι να κάνεις

### 1. Το control

Καμία ρύθμιση δεν αναφέρεται με το όνομά της στο `apps/web` — ολόκληρη η φόρμα
χτίζεται από το `GET /admin/settings/schema`. Το `PriorityMappingList.vue`
δένει στο **control type** `'priority-mapping-list'`, ποτέ στο κλειδί
`zohoDeskPriorities`.

Τέσσερα πεδία ανά γραμμή: `key`, `label`, `description`, `zohoPriority`. Το
τελευταίο είναι **λίστα επιλογής** από το `GET /admin/discovery/desk/priorities`
(T76), στο ίδιο μοτίβο on-demand φόρτωσης που χρησιμοποιεί ήδη το
`DepartmentMappingList` για τα τμήματα.

Όταν το discovery δεν απαντά ή γυρίζει κενή λίστα, το πεδίο πέφτει σε
**ελεύθερο κείμενο** με ορατή εξήγηση. Μην κλειδώσεις τον χειριστή έξω από τη
ρύθμιση επειδή λείπει ένα scope (D19: «δεν ξέρω» δεν είναι «όχι»).

Κενή λίστα χρειάζεται ρητή διατύπωση στο UI: σημαίνει «Normal, Medium, High
όπως τα δέχεται το Desk», όχι «καμία προτεραιότητα».

### 2. Ιστορικό και σύνοψη

- `format-setting-value.ts`: νέος τύπος στο union και case που δίνει τα `label`
  ενωμένα, με `EMPTY_VALUE` για κενή λίστα — ίδιο με το `department-mapping-list`.
- `HistoryDiff.vue`: το ίδιο control τροφοδοτεί φόρμα **και** ιστορικό, ώστε τα
  δύο να λένε το ίδιο πράγμα με τα ίδια λόγια.

### 3. Τεκμηρίωση

- `plan/ARCHITECTURE.md`: το νέο setting, το νέο endpoint, η νέα μέθοδος του
  Desk client, η `resolvePriority`.
- `plan/ADR.md`: ενημέρωσε το bullet του D13 στο `## PATTERNS` — δεν το
  διαγράφεις, το κάνεις «προεπιλογή του D31». Πρόσθεσε το τίμημα του D31 στο
  `## TRADEOFFS`. Μετά **συγχρόνισε το γράφημα**: `manage_adr(mode='update')`
  με ολόκληρο το κείμενο από το `## PURPOSE` και κάτω, και **επαλήθευσε με
  `mode='get'` συγκρίνοντας περιεχόμενο** — το `{"status":"updated"}` επιστρέφει
  και όταν δεν έχει γραφτεί τίποτα. Υπέθεσε ότι το γράφημα είναι κενό (τέσσερις
  συνεχόμενες φορές ήταν) και γράψε τα πάντα, χωρίς πίνακες και backticks.
- `README.md` / `plan/README.md`: πώς ρυθμίζεται η αντιστοίχιση και τι σημαίνει
  κενή λίστα.

Αν το T76 βρήκε ότι λείπει το scope `Desk.settings.READ`, γράψ' το ρητά στο
runbook — μαζί με το τι χάνεται όσο λείπει (dropdown και ζωντανό validation,
όχι η ίδια η ρύθμιση).

## Acceptance

- Test ότι το control εμφανίζεται από `control.type`, χωρίς αναφορά στο κλειδί.
- Test ότι το `zohoPriority` γίνεται dropdown με τις τιμές του discovery.
- Test ότι αποτυχία ή κενή απάντηση του discovery δίνει ελεύθερο κείμενο, όχι
  κλειδωμένο ή άδειο control.
- Test ότι προσθήκη, επεξεργασία και διαγραφή γραμμής βγάζουν σωστό payload.
- Test ότι κενή λίστα εμφανίζεται με το `EMPTY_VALUE` στη σύνοψη και στο
  ιστορικό, και ότι το diff δείχνει labels.
- `pnpm test:web` πράσινο. Επειδή το task αγγίζει και τεκμηρίωση του api,
  τρέξε **και** `pnpm test`, `pnpm build`, `pnpm typecheck`.
- Το `manage_adr(mode='get')` επιστρέφει το ενημερωμένο κείμενο (σύγκριση
  περιεχομένου, όχι status).

## Μην κάνεις

- Μην γράψεις πουθενά στο `apps/web` το όνομα `zohoDeskPriorities`.
- Μην καλέσεις το discovery σε κάθε render — on-demand, όπως τα τμήματα (D23:
  καμία κλήση προς Zoho ανά προβολή).
- Μην διαγράψεις το D13 από την τεκμηρίωση· είναι η προεπιλογή, όχι σφάλμα.
- Μην θεωρήσεις περασμένη την εγγραφή του ADR χωρίς σύγκριση περιεχομένου.
