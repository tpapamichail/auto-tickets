# T73 — Το Triage Explorer δείχνει τι στάλθηκε στο μοντέλο

    Status: done
    Phase: 15
    depends_on: T72
    blocks: —

## Στόχος

Το `AuditTimeline` δείχνει σήμερα το `redactedInput` κάτω από το «Τι είδε το
μοντέλο (καθαρισμένο)» — δηλαδή μόνο το σώμα. Μετά το T72 υπάρχει στο wire το
`sentPrompt`: το user message αυτούσιο, με αποστολέα, λογοκριμένο θέμα,
λογοκριμένο σώμα και οριοθέτες. Αυτό είναι που πρέπει να βλέπει ο χειριστής
όταν ελέγχει αν το redaction αφαίρεσε τα ευαίσθητα.

## Αρχεία

- `apps/web/app/components/triage/AuditTimeline.vue`
- `apps/web/app/components/triage/AuditTimeline.spec.ts`

**Μην αγγίξεις** api, `packages/shared` ή αρχεία `.md`.

## Τι να κάνεις

Στη θέση του σημερινού `details`:

- Όταν το `audit.sentPrompt` είναι μη κενό → δείξ' το, με summary
  **«Τι στάλθηκε στο μοντέλο (αυτούσιο)»**.
- Αλλιώς → η σημερινή συμπεριφορά ακριβώς: `redactedInput` με summary
  **«Τι είδε το μοντέλο (καθαρισμένο)»**. Οι εγγραφές πριν το T72 δεν έχουν
  `sentPrompt` και δεν επιτρέπεται να εμφανίζονται άδειες.
- Ποτέ **και τα δύο** μαζί: το `sentPrompt` είναι υπερσύνολο του
  `redactedInput` και δύο κουτιά με το ίδιο σχεδόν κείμενο κάνουν τον έλεγχο
  δυσκολότερο, όχι ευκολότερο.

Ίδιο styling με τα υπάρχοντα `details` (`whitespace-pre-wrap`, `overflow-x-auto`)
— το κείμενο είναι πολυγραμμικό και οι οριοθέτες πρέπει να φαίνονται όπως
είναι. Καμία αλλαγή στη σειρά των στοιχείων της εγγραφής.

## Ροή

TDD με vitest, RED πρώτα. Το output του `pnpm test:web` μπαίνει στην αναφορά.

## Acceptance

- `pnpm test:web` πράσινο, `pnpm typecheck` καθαρό.
- Test: με `sentPrompt` γεμάτο, το component δείχνει το κείμενό του και τη νέα
  ετικέτα, και **δεν** δείχνει το `redactedInput`.
- Test: με `sentPrompt` κενό ή απόν, το component δείχνει το `redactedInput`
  με τη σημερινή ετικέτα.

## Μην κάνεις

- Μην περικόψεις, μη «μορφοποιήσεις» και μην κρύψεις μέρος του `sentPrompt`.
- Μην προσθέσεις νέα κλήση στο api — το πεδίο έρχεται με το υπάρχον
  `GET /admin/messages/:id`.
- Μην αλλάξεις τα υπόλοιπα `details` (ωμή απάντηση, parsedResult).
