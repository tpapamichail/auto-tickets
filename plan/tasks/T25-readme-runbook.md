# T25 — README & runbook

    Status: todo
    Phase: 7
    depends_on: T22
    blocks: —

## Στόχος

Τεκμηρίωση που επιτρέπει σε κάποιον άλλον να σηκώσει, να παρακολουθήσει και
να διορθώσει το service χωρίς να διαβάσει τον κώδικα.

## Αρχεία

- `README.md` (αντικατάσταση του NestJS scaffold README)
- `docs/RUNBOOK.md`

## Τι να κάνεις

### README.md
- Τι κάνει το service, σε 5 γραμμές.
- **Η ασυμμετρία κόστους**: χαμένο αίτημα ≫ περιττό ticket. Γιατί όλα
  καταλήγουν `NEEDS_REVIEW` σε αμφιβολία.
- Προαπαιτούμενα: Node 22, pnpm, Mongo, Redis.
- Setup βήμα-βήμα, με τη διαδικασία OAuth του Zoho: **ένας** Self Client,
  **δύο** *Generate Code* (Mail scopes / Desk scopes) → δύο refresh tokens
  (δες `plan/DECISIONS.md` D2).
- Πίνακας **όλων** των env vars: όνομα, τι κάνει, default, υποχρεωτικό ή όχι.
- Πώς τρέχεις σε shadow mode και πώς διαβάζεις το report.
- Διάγραμμα ροής της pipeline.

### docs/RUNBOOK.md
Ένα section ανά σενάριο, με συμπτώματα → διάγνωση → ενέργεια:

1. **Το `/health` επιστρέφει 503** — ποιο component, πώς ελέγχεται.
2. **Η ουρά μεγαλώνει** — concurrency, rate limits, πού κοιτάς.
3. **Το circuit breaker είναι ανοιχτό** — τι σημαίνει, πότε κλείνει μόνο του.
4. **Όλα πάνε σε `NEEDS_REVIEW`** — πρώτος ύποπτος: το μοντέλο δεν υποστηρίζει
   `structured_outputs` (D10). Πώς επιβεβαιώνεται από το audit collection.
5. **Zoho 401 σε βρόχο** — refresh token ανακλήθηκε· πώς εκδίδεται νέο.
6. **Zoho 429** — backoff, τι είναι φυσιολογικό.
7. **Μηνύματα κολλημένα σε `CLAIMED`** — ο reaper, πότε ανησυχείς.
8. **Πώς κλείνεις το shadow mode** — τι να ελέγξεις στο report πρώτα,
   πώς γίνεται rollback.
9. **Πώς αλλάζεις μοντέλο LLM** — env var, boot check, τι να παρακολουθήσεις.
10. **Πώς προσθέτεις κατηγορία ή department** — ποια αρχεία αγγίζεις.

Πρόσθεσε ενότητα «Τι **δεν** κάνει το service» με τα non-goals, ώστε να μη
δημιουργούνται λάθος προσδοκίες.

## Acceptance

- Ένας τρίτος μπορεί να σηκώσει το service τοπικά ακολουθώντας μόνο το README.
- Κάθε env var του `.env.example` εμφανίζεται στον πίνακα.
- Κάθε σενάριο του runbook έχει συγκεκριμένη ενέργεια, όχι «ελέγξτε τα logs».

## Μην κάνεις

- Μην αφήσεις το boilerplate NestJS README.
- Μη γράψεις οδηγίες για Docker/K8s/CI (non-goals).
- Μη βάλεις πραγματικά secrets ή IDs στα παραδείγματα.
