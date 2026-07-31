# T70 — UI: το μήνυμα που δεν έγινε ticket φαίνεται ως τέτοιο

    Status: todo
    Phase: 14
    depends_on: T69
    blocks: T71

## Στόχος

Στο Triage Explorer, ένα μήνυμα με `status: TICKETED` και
`deskWritesEnabled: false` πρέπει να διαβάζεται με μια ματιά ως «ταξινομήθηκε
και σημάνθηκε, αλλά ticket δεν δημιουργήθηκε» — αλλιώς το κενό `deskTicketId`
διαβάζεται ως αποτυχία του Desk (D29).

## Αρχεία

- `apps/web/app/pages/triage/index.vue` + το spec της σελίδας αν υπάρχει
- `apps/web/app/pages/triage/[id].vue`
- `apps/web/app/stores/triage.ts` + `.spec.ts` (μόνο αν το store κάνει
  mapping που χρειάζεται το νέο πεδίο)
- `apps/web/app/utils/triage-display.ts` + `.spec.ts` (αν εκεί ζει η λογική
  των badges)

**Μην αγγίξεις** το `apps/api/`, το `packages/shared/` (το πεδίο ήρθε στο
T69), τις ρυθμίσεις ή τη φόρμα ρυθμίσεων.

## Τι να κάνεις

### 1. Badge, δίπλα στο υπάρχον shadow badge

Και στις δύο σελίδες (λίστα και λεπτομέρεια) υπάρχει ήδη `UBadge` με
`v-if="...shadowMode"`. Πρόσθεσε δεύτερο badge με την ίδια δομή:

- Συνθήκη: `!shadowMode && !deskWritesEnabled`. **Ποτέ και τα δύο μαζί** — σε
  shadow mode το `deskWritesEnabled` δεν έχει σημασία, και δύο badges θα
  έλεγαν αντιφατικά πράγματα.
- Κείμενο: κάτι σαν «χωρίς ticket» στη λίστα (ο χώρος είναι στενός) και
  πληρέστερο στη λεπτομέρεια, π.χ. «εγγραφές Desk κλειστές — δεν
  δημιουργήθηκε ticket».
- Χρώμα: **όχι** `error`. Δεν είναι σφάλμα, είναι ρύθμιση του χειριστή —
  διάλεξε τόνο προειδοποίησης/ουδέτερο, συνεπή με το υπάρχον `info` του
  shadow badge.

Ακολούθησε τα υπάρχοντα props (`size`, `variant`, `title`) — η γραμμή πρέπει
να διαβάζεται σαν να γράφτηκε μαζί με τη διπλανή της.

### 2. Το κενό `deskTicketId`

Όπου η λεπτομέρεια δείχνει το ticket id, ένα μήνυμα αυτής της λειτουργίας
πρέπει να λέει τον λόγο αντί για παύλα ή κενό. Αν η σελίδα έχει ήδη
fallback κείμενο για απόν id, αρκεί να το κάνεις συνθήκη-ειδικό.

## Acceptance

- Test: γραμμή με `deskWritesEnabled: false`, `shadowMode: false` → το νέο
  badge εμφανίζεται.
- Test: `shadowMode: true` **και** `deskWritesEnabled: false` → **μόνο** το
  shadow badge, ποτέ και τα δύο.
- Test: `deskWritesEnabled: true` → κανένα νέο badge (regression guard: η
  συνήθης γραμμή δεν αποκτά θόρυβο).
- Test: απόν πεδίο σε παλιό μήνυμα → καμία αλλαγή στην εμφάνιση (το api το
  γεμίζει `true`, αλλά το UI δεν πρέπει να σκάει αν λείψει).
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Μην αλλάξεις το `StatusBadge` ή τη σημασία των status.
- Μην προσθέσεις φίλτρο ή στήλη στη λίστα — μόνο το badge· το φίλτρο θα
  προστεθεί αν ζητηθεί.
- Μην αγγίξεις τη σελίδα ρυθμίσεων: το νέο boolean εμφανίζεται ήδη αυτόματα
  από το `control: { type: 'boolean' }` του T68.
