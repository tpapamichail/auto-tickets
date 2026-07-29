# T47 — Εξερεύνηση triage: λίστα και λεπτομέρεια

    Status: todo
    Phase: 10
    depends_on: T42, T43
    blocks: T48

## Στόχος

Οι σελίδες `/triage` και `/triage/[id]`: η απάντηση στο «γιατί αυτό το
email κατέληξε εκεί;» — λίστα με φίλτρα πάνω στο `GET /admin/messages`,
και λεπτομέρεια με την πλήρη απόφαση και το classification audit.

## Αρχεία

- `apps/web/app/pages/triage/index.vue`
- `apps/web/app/pages/triage/[id].vue`
- `apps/web/app/stores/triage.ts` (+ tests)
- `apps/web/app/components/triage/` — `MessageFilters.vue`,
  `DecisionCard.vue`, `AuditTimeline.vue`, `StatusBadge.vue`
  (+ tests όπου έχει λογική)
- `apps/web/app/utils/` — ό,τι μορφοποίηση κοινή χρειαστεί

## Τι να κάνεις

### Λίστα

- `UTable` με server-side pagination πάνω στο store· στήλες:
  `receivedTime` (τοπική ώρα), `fromAddress`, `subject`, `StatusBadge`,
  `decisionPath`, category, department key, ticket ένδειξη.
- Φίλτρα: status, decisionPath, ελεύθερο κείμενο (`q`), εύρος ημερών.
  **Όλα ζουν στο URL query** — το dashboard (T46) κάνει link σε
  `/triage?status=NEEDS_REVIEW`, και το refresh/back κρατούν την
  κατάσταση. Το store χτίζει το query string από τα params (debounce στο
  ελεύθερο κείμενο).
- Default προβολή: χωρίς φίλτρα, νεότερα πρώτα. Κενό αποτέλεσμα → σαφές
  empty state που ξεχωρίζει «δεν υπάρχουν δεδομένα» από «τα φίλτρα δεν
  έπιασαν τίποτα».

### Λεπτομέρεια

- Πάνω: subject, fromAddress, receivedTime, `StatusBadge`, shadowMode
  badge αν ισχύει.
- `DecisionCard`: το `decision` του pipeline — category, department
  (key + το label από το settings schema αν υπάρχει), confidences σε
  σχέση με τα thresholds, summary/reason. `deskTicketId` με κουμπί
  αντιγραφής. `NEEDS_REVIEW` → ο λόγος πρώτος και ευανάγνωστος.
- `AuditTimeline`: οι εγγραφές του audit νεότερη πρώτη — promptVersion,
  μοντέλο, settingsVersion, usage tokens, και το πλήρες structured
  output σε αναδιπλούμενο JSON block.
- `attempts` / `lastError` ορατά όταν υπάρχουν — εκεί κοιτάς όταν κάτι
  κόλλησε.
- Το «άνοιξε το email»: δείξε `zohoMessageId` και τον φάκελο-προορισμό
  (D16) με copy — **όχι** ζωντανό περιεχόμενο email (D23).

## Acceptance

- Store tests: URL ↔ φίλτρα και στις δύο κατευθύνσεις, debounce του `q`,
  pagination, 404 στη λεπτομέρεια → σελίδα «δεν βρέθηκε», σφάλμα δικτύου
  → ορατό μήνυμα με retry.
- Component tests: `DecisionCard` για τις τρεις εκβάσεις (TICKETED /
  SKIPPED / NEEDS_REVIEW με λόγο), `AuditTimeline` με 0, 1 και πολλές
  εγγραφές.
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Καμία ενέργεια πάνω σε μήνυμα — ούτε replay, ούτε «στείλε για
  ξανα-ταξινόμηση» (D23, read-only v1).
- Μην φέρεις σώμα email από πουθενά.
- Μην αλλάξεις το `apps/api` — αν λείπει κάτι από το response του T42,
  σημείωσέ το στην αναφορά σου.
