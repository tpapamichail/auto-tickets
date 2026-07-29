# T48 — Τεκμηρίωση, runbook, συγχρονισμός ADR

    Status: done
    Phase: 10
    depends_on: T44, T45, T46, T47
    blocks: —

## Στόχος

Μετά το πράσινο τέλος της Φάσης 10, τα docs λένε την αλήθεια για το
monorepo και το UI, και το ADR (αρχείο **και** knowledge graph)
αποτυπώνει τη νέα εικόνα.

## Αρχεία

- `README.md` (ρίζα) — δομή monorepo, εντολές, πώς σηκώνεται το σύνολο
- `docs/` runbook — τα νέα βήματα λειτουργίας (UNCONFIGURED → ρύθμιση
  από το UI, πού κοιτάς το NEEDS_REVIEW)
- `CLAUDE.md` — η ενότητα «Εντολές» (μονοπάτια/filters μετά το T40,
  `test:web`, `dev`)
- `plan/ADR.md` — STACK και ARCHITECTURE ενότητες
- `plan/README.md` — Status των T40–T48

## Τι να κάνεις

1. Root README: το δέντρο του D21, prerequisites, `pnpm dev` (τι σηκώνει
   και σε ποιες θύρες), τα δύο `.env` (apps/api πλήρες, apps/web τα δύο
   κλειδιά του proxy), και η ρητή προειδοποίηση του D22: το web δεν έχει
   authentication — μόνο localhost.
2. Runbook: το σενάριο «φρέσκια εγκατάσταση» ξαναγραμμένο ώστε η ρύθμιση
   να γίνεται από το UI αντί για curl στο admin API· το σενάριο «ήρθε
   email και δεν έγινε ticket» να περνά από το `/triage`.
3. `plan/ADR.md`: ενημέρωσε STACK (Nuxt 4, Nuxt UI, Pinia, monorepo) και
   ARCHITECTURE (apps/api, apps/web, proxy, read endpoints) — σύντομα,
   στο ύφος του αρχείου. Μετά συγχρόνισε το knowledge graph:
   `manage_adr(mode='update')` και **υποχρεωτικά** επαλήθευση με
   `mode='get'` αμέσως μετά — το update επιστρέφει «updated» και όταν δεν
   έχει γράψει τίποτα (γνωστή παγίδα, δες την προειδοποίηση στην κορυφή
   του ADR.md: απλό markdown, χωρίς πίνακες).
4. `plan/README.md`: Status `done` όπου ισχύει, και ενημέρωση των
   ανοιχτών blockers αν έκλεισε κάτι.

## Acceptance

- Ένας νέος χειριστής, με μόνο το README και το runbook, σηκώνει mongo/
  redis, api, web, ρυθμίζει από το UI, και βλέπει το πρώτο μήνυμα στο
  `/triage` — χωρίς να ανοίξει κανένα task file.
- Κάθε εντολή που αναφέρουν README/CLAUDE.md έχει εκτελεστεί και δουλεύει.
- `manage_adr(mode='get')` επιστρέφει το νέο περιεχόμενο.

## Μην κάνεις

- Καμία αλλαγή κώδικα — αν τα docs αποκαλύψουν bug, γράψε το στην
  αναφορά σου.
- Μην ξαναγράψεις τα DECISIONS — μόνο παραπομπές σε D21–D23.
