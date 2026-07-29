# T44 — Φόρμα ρυθμίσεων: schema-driven, discovery, PUT

    Status: done
    Phase: 10
    depends_on: T41, T43
    blocks: T45

## Στόχος

Η σελίδα `/settings`: φόρμα που **παράγεται** από το
`GET /admin/settings/schema` (ομάδες, controls, labels, help), με
discovery dropdowns, αποστολή μόνο των αλλαγμένων κλειδιών, και χαρτογράφηση
των 422 σφαλμάτων πάνω στα πεδία. Ο λόγος ύπαρξης του admin API (D18).

## Αρχεία

- `apps/web/app/pages/settings.vue`
- `apps/web/app/stores/settings.ts` (+ tests)
- `apps/web/app/stores/discovery.ts` (+ tests)
- `apps/web/app/components/settings/` — `SettingsGroup.vue`,
  `SettingControl.vue` (dispatch ανά `control.type`),
  `DepartmentMappingList.vue`, `StringListInput.vue` (+ tests όπου έχει
  λογική)

## Τι να κάνεις

### Store

- `load()`: παράλληλα `GET /api/admin/settings` + `/api/admin/settings/schema`·
  κρατά `saved` (server state) και `draft` (form state).
- `changedKeys` (getter): deep σύγκριση `draft` ↔ `saved`.
- `save()`: **PUT μόνο με τα αλλαγμένα κλειδιά** — ποτέ ολόκληρο το
  αντικείμενο. Το validation του api είναι ανά κλειδί (D19)· ένα πλήρες
  PUT θα «άγγιζε» και ό,τι δεν άλλαξε ο χρήστης.
- 422 → χαρτογράφηση στα πεδία: το payload λέει code και key
  (`MISSING`, `UNSUPPORTED`, `DEPARTMENT_NOT_IN_ORG` με τα ονόματα των
  άκυρων `key`) — δείξε το σφάλμα **πάνω στο πεδίο**, με το ελληνικό
  μήνυμα του api, όχι σε generic toast. Επιτυχία → refresh του `saved`,
  toast, και ενημέρωση του health store (μπορεί να έλυσε το UNCONFIGURED).

### Rendering

- Μία κάρτα ανά `group` του schema, με τη σειρά του schema.
- `SettingControl` ανά `control.type`: string/number/boolean → `UInput` /
  `UInputNumber` / `USwitch`· select με discovery source → `USelectMenu`·
  `string-list` → tags input· `department-mapping-list` →
  `DepartmentMappingList`.
- `required` κλειδιά χωρίς τιμή → ορατή ένδειξη (αυτά κρατούν το σύστημα
  UNCONFIGURED)· `restartRequired` → badge «απαιτεί επανεκκίνηση».
- Dirty state: κουμπί «Αποθήκευση» ενεργό μόνο με αλλαγές· προειδοποίηση
  σε φυγή από τη σελίδα με άσωστες αλλαγές.

### Discovery

- `discovery.ts`: lazy fetch ανά πηγή (mail folders, desk organizations,
  desk departments, llm models) με κουμπί refresh στο αντίστοιχο πεδίο.
- Αποτυχία discovery **δεν** κλειδώνει τη φόρμα: το select πέφτει σε
  ελεύθερη εισαγωγή τιμής με ορατό warning (πνεύμα D19 — unreachable δεν
  μπλοκάρει).

### `DepartmentMappingList`

Πίνακας γραμμών `{ key, label, description, zohoDepartmentId }` με
προσθήκη/αφαίρεση/αναδιάταξη· το `zohoDepartmentId` είναι select από το
discovery. Client-side έλεγχοι ίδιοι με το zod του T37 (μορφή `key`,
μοναδικότητα, όρια μήκους) για άμεση ανάδραση — ο server μένει η αλήθεια.

## Acceptance

- Store tests: `changedKeys` (πρωτόγονα, arrays, objects), PUT με μόνο τα
  αλλαγμένα, 422 mapping ανά code, refresh μετά από επιτυχία.
- Component tests: `DepartmentMappingList` (μοναδικότητα key, ελληνικά
  μηνύματα), `SettingControl` dispatch ανά τύπο.
- Χειροκίνητο σενάριο στο runbook του T48: φρέσκια βάση → UNCONFIGURED →
  συμπλήρωση από το UI → ready.
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Μην ξαναγράψεις validation schema στο web — client-side μόνο ό,τι
  χρειάζεται για UX· η αλήθεια είναι το PUT του api.
- Μην δείξεις/ζητήσεις bootstrap ρυθμίσεις ή secrets — δεν είναι καν στο
  schema endpoint (D17)· μην τα «συμπληρώσεις» από αλλού.
- Μην κάνεις hardcode λίστες τιμών που δίνει το schema ή το discovery.
- Μην αγγίξεις το ιστορικό — είναι το T45.
