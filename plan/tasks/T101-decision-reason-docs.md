# T101 — Τεκμηρίωση του D37 και συγχρονισμός ADR

    Status: done
    Phase: 19
    depends_on: T98, T99, T100
    blocks: —

## Στόχος

Το D37 είναι ήδη γραμμένο στο `plan/DECISIONS.md`. Αυτό το task το διαχέει
στα υπόλοιπα σημεία που πρέπει να συμφωνούν, χωρίς να αγγίξει κώδικα.

## Αρχεία

- `plan/README.md` (κατάσταση φάσης + γράφημα εξαρτήσεων για T98–T101)
- `plan/ARCHITECTURE.md` (τα δύο νέα πεδία στο `processed_messages`, το νέο
  query param στο `GET /admin/messages`)
- `plan/ADR.md`
- `README.md` / runbook — **μόνο** αν περιγράφουν το Triage Explorer ή τα
  φίλτρα της λίστας· αλλιώς άφησέ τα ως έχουν
- `codebase-memory-mcp`: `manage_adr(mode='update')`

**Μην αγγίξεις** κώδικα, tests, `plan/tasks/T98–T100` (μόνο το `Status:`
τους αν χρειαστεί).

## Τι να κάνεις

1. **`plan/README.md`** — νέα παράγραφος κατάστασης στο μοτίβο των
   προηγούμενων φάσεων: «Η Φάση 19 (T98–T101) είναι `done` (2026-08-06,
   D37): ο λόγος κάθε SKIP και NEEDS_REVIEW γράφεται πλέον στο
   `processed_messages` (`decisionReason` + `decisionDetail`), φιλτράρεται
   στο `GET /admin/messages` και φαίνεται στο Triage Explorer· χωρίς
   backfill — τα μηνύματα πριν την αλλαγή δείχνουν `—`.» Και οι γραμμές του
   γραφήματος εξαρτήσεων.
2. **`plan/ARCHITECTURE.md`** — τα δύο πεδία στην περιγραφή του
   `processed_messages`, με μία γραμμή για το ότι το `decisionDetail` είναι
   κωδικός και ποτέ περιεχόμενο email· και το `reason` στα query params της
   λίστας.
3. **`plan/ADR.md`** — μία γραμμή στη σύνοψη των δεσμευτικών κανόνων: ο
   λόγος της απόφασης είναι δεδομένο της Mongo, όχι log. Το ADR
   **συνοψίζει, δεν αντικαθιστά** — μην αντιγράψεις το D37.
4. **`codebase-memory-mcp`** — `manage_adr(mode='update')` με το νέο κείμενο
   του `ADR.md` και επαλήθευση με `mode='get'`. Το `project` είναι το πλήρες
   slug `Users-thomaspapamichail-projects-auto-tickets`, **ποτέ** σκέτο
   `auto-tickets`· έλεγχος ύπαρξης πάντα με `mode='sections'`, γιατί το
   εργαλείο μπορεί να αναφέρει ψευδώς `no_adr`.

## Acceptance

- Το `plan/README.md` αναφέρει τη Φάση 19 και τα τέσσερα tasks με σωστές
  εξαρτήσεις.
- Το `ARCHITECTURE.md` περιγράφει και τα δύο πεδία και το query param.
- Το `ADR.md` έχει τη νέα γραμμή, χωρίς αντιγραφή του D37.
- `manage_adr(mode='get')` επιστρέφει το ενημερωμένο κείμενο.
- Καμία αλλαγή σε αρχείο κώδικα ή test (`git diff --stat` το δείχνει).

## Μην κάνεις

- Μην ξαναγράψεις το D37 στο `DECISIONS.md` — υπάρχει ήδη.
- Μην τεκμηριώσεις backfill ή migration: δεν υπάρχει, σκόπιμα.
