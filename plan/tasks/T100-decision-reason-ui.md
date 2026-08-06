# T100 — Ο λόγος στο Triage Explorer: λεπτομέρεια, λίστα, φίλτρο

    Status: done
    Phase: 19
    depends_on: T98, T99
    blocks: T101

## Στόχος

Ο χειριστής βλέπει **γιατί** κόπηκε ή πήγε σε έλεγχο ένα μήνυμα, χωρίς να
ανοίξει logs. Διάβασε το **D37** στο `plan/DECISIONS.md`.

Τρία σημεία: γραμμή στη λεπτομέρεια, στήλη στη λίστα, φίλτρο στα φίλτρα. Τα
πεδία `decisionReason` / `decisionDetail` και το query param `reason`
υπάρχουν ήδη στο wire (T98, T99) — αυτό το task **μόνο** τα εμφανίζει.

## Αρχεία

- `apps/web/app/utils/triage-display.ts` (νέα `decisionReasonLabel`)
- `apps/web/app/components/triage/DecisionCard.vue`
- `apps/web/app/pages/triage/index.vue`
- `apps/web/app/components/triage/MessageFilters.vue`
- τα αντίστοιχα `*.spec.ts` (vitest, δίπλα στο αρχείο)

**Μην αγγίξεις** `apps/api/`, `packages/shared/`, τα settings components.

## Τι να κάνεις

### 1. Ελληνικές ετικέτες

Στο `triage-display.ts`, στο μοτίβο της υπάρχουσας `decisionPathLabel`:

```ts
export function decisionReasonLabel(reason: DecisionReason | null): string
```

Ένα map κωδικός → ελληνική φράση, για **όλους** τους κωδικούς των
`SKIP_REASONS` και `NEEDS_REVIEW_REASONS`. Ενδεικτικά:

| κωδικός | ετικέτα |
|---|---|
| `AUTO_SUBMITTED` | Αυτόματο ή μαζικό μήνυμα |
| `DROP_SENDER` | Αποστολέας σε λίστα απόρριψης |
| `BLOCKED_DOMAIN` | Domain σε λίστα αποκλεισμού |
| `NOT_SUPPORT_REQUEST` | Δεν είναι αίτημα υποστήριξης |
| `LOW_CONFIDENCE` | Χαμηλή βεβαιότητα του μοντέλου |
| `LOW_DEPARTMENT_CONFIDENCE` | Χαμηλή βεβαιότητα για το τμήμα |
| `LLM_UNAVAILABLE` | Το μοντέλο δεν ήταν διαθέσιμο |
| `LLM_INVALID_OUTPUT` | Άκυρη απάντηση του μοντέλου |
| `LLM_ERROR` | Σφάλμα του παρόχου |
| `CONTENT_UNAVAILABLE` | Το περιεχόμενο δεν ανακτήθηκε |
| `CONTENT_EMPTY` | Κενό περιεχόμενο μετά την κανονικοποίηση |
| `CONTAINS_CREDENTIALS` | Πιθανά διαπιστευτήρια στο κείμενο |
| `CONTENT_BLOCKED_SENSITIVE` | Μπλοκαρίστηκε από τη λογοκρισία |

`null` → `'—'`. Άγνωστος κωδικός → επιστρέφει τον **ίδιο τον κωδικό**, ποτέ
κενό: ένα enum που μεγαλώνει στο api δεν πρέπει να εξαφανίζει πληροφορία στο
UI. Κατοχύρωσέ το με test που περνά όλη τη λίστα κωδικών και απαιτεί μη κενή,
διαφορετική από τον κωδικό ετικέτα για καθέναν (δηλαδή: κανένας ξεχασμένος).

### 2. Λεπτομέρεια — `DecisionCard.vue`

Δύο γραμμές στο υπάρχον `<dl>`, αμέσως μετά το «Ποιος έκρινε»:

- **Λόγος** — `decisionReasonLabel(...)` και δίπλα ο ωμός κωδικός σε
  δευτερεύον στυλ (ο χειριστής που ρυθμίζει κανόνες τον χρειάζεται).
- **Ένδειξη** — το `decisionDetail`· η γραμμή **δεν εμφανίζεται καθόλου** όταν
  είναι `null`, αντί για παύλα.

Όταν `decisionReason` είναι `null`, η γραμμή «Λόγος» δείχνει `—` με tooltip
«μήνυμα πριν την καταγραφή λόγου» — τα ιστορικά documents δεν έχουν πεδίο
(D37, κανένα backfill).

### 3. Λίστα — `pages/triage/index.vue`

Νέα στήλη **«Λόγος»** μετά το «Ποιος έκρινε», στο ίδιο μοτίβο με το
`decisionPath-cell`: συμπαγές badge με τον κωδικό, `title` την ελληνική
ετικέτα, και το `decisionDetail` δίπλα με `·` όταν υπάρχει. `—` όταν λείπει.
Η στήλη δεν πρέπει να σπάει το layout σε στενή οθόνη — ακολούθησε ό,τι κάνουν
οι υπάρχουσες στήλες για truncation.

### 4. Φίλτρο — `MessageFilters.vue`

Τρίτο `USelect` «Λόγος», ακριβώς στο μοτίβο του «Ποιος έκρινε»: τιμή `ALL`
για «Όλοι οι λόγοι», αλλιώς ο κωδικός. Οι επιλογές είναι όλοι οι κωδικοί με
την ελληνική ετικέτα. Το φίλτρο ταξιδεύει ως `reason` στο query (T99) και
συμμετέχει στο «Καθάρισμα» όπως τα υπόλοιπα.

## Acceptance

- Test: `decisionReasonLabel` καλύπτει **κάθε** κωδικό των δύο enum (test που
  τα διατρέχει, ώστε νέος κωδικός στο api να σπάει εδώ).
- Test: `null` → `'—'`· άγνωστος κωδικός → ο ίδιος ο κωδικός.
- Test (DecisionCard): μήνυμα με `AUTO_SUBMITTED` + `precedence` δείχνει και
  τα δύο· χωρίς `decisionDetail` η γραμμή «Ένδειξη» **δεν** υπάρχει στο DOM.
- Test (DecisionCard): `decisionReason: null` → `—`.
- Test (index): η στήλη «Λόγος» δείχνει κωδικό και detail· `—` όταν λείπουν.
- Test (MessageFilters): επιλογή λόγου γράφει `reason` στα φίλτρα· το
  «Καθάρισμα» το μηδενίζει.
- `pnpm test:web` πράσινο, `pnpm typecheck`, `pnpm build`.

## Μην κάνεις

- Μην καλέσεις ζωντανό Zoho ή api σε test — `$fetch` mocked (D23).
- Μην αλλάξεις τις υπάρχουσες στήλες ή φίλτρα.
- Μην προσθέσεις ενέργειες χειριστή γύρω από τον λόγο — η οθόνη μένει
  read-only εκτός των ρητών εξαιρέσεων του D33.
