# T17 — Email fixtures & tests (≥15)

    Status: done
    Phase: 4
    depends_on: T03, T04, T16
    blocks: —

## Στόχος

Σώμα από ≥15 ρεαλιστικά emails που κλειδώνει τη συμπεριφορά
normalize → redact → rules. Είναι το δίχτυ ασφαλείας για κάθε μελλοντική
αλλαγή στους κανόνες.

## Αρχεία

- `test/fixtures/emails/*.json`
- `test/fixtures/emails/index.ts`
- `src/classification/rules/rule-engine.fixtures.spec.ts`

## Τι να κάνεις

Κάθε fixture: `{ name, headers, from, subject, bodyHtml|bodyText, expected }`
όπου `expected` δηλώνει το αναμενόμενο `RuleOutcome | null` **και** σημεία
ελέγχου για normalize/redact.

Κάλυψη — τουλάχιστον ένα ανά κατηγορία:

1. Ελληνικό αίτημα υποστήριξης (πλήρες, καθαρό) → `null`
2. Αγγλικό αίτημα υποστήριξης → `null`
3. Out-of-office με `Auto-Submitted: auto-replied` → `SKIP`
4. Mailing list με `Precedence: bulk` + `List-Id` → `SKIP`
5. `mailer-daemon@` bounce → `SKIP`
6. `noreply@` ειδοποίηση → `SKIP`
7. Newsletter από blocked domain → `SKIP`
8. Απάντηση σε υπάρχον thread → `APPEND_TO_TICKET`
9. Ειδοποίηση registrar (λήξη domain) → `null` (πάει στο LLM — D5)
10. Ειδοποίηση datacenter (maintenance) → `null`
11. Marketing/spam στα ελληνικά → `null`
12. Αίτημα **με κωδικό** (`ο κωδικός: hunter2`) → `null` + redaction hit
13. Email με IBAN → redaction hit
14. Email με αριθμό κάρτας (έγκυρος Luhn) → redaction hit
15. Email με 9ψήφιο αριθμό παραγγελίας (**όχι** ΑΦΜ) → **κανένα** hit
16. Μακρύ HTML email με quoted chain 5 επιπέδων → κόβεται στο πρώτο
17. Email με signature `-- \nΓιάννης` → κόβεται
18. Πολύ σύντομο email (`ok`) → signature stripper **δεν** το καταστρέφει

## Acceptance

- Και τα ≥15 fixtures περνούν.
- Το test τρέχει όλα τα fixtures σε table-driven μορφή, με το `name` στο
  μήνυμα αποτυχίας ώστε να φαίνεται ποιο έσπασε.
- Coverage στα `text/` και `rules/` ≥ 85%.

## Μην κάνεις

- **Μη βάλεις πραγματικά δεδομένα πελατών** στα fixtures — κατασκεύασέ τα.
  Καμία αληθινή διεύθυνση email, IBAN, ή ΑΦΜ.
- Μην κάνεις τα fixtures να εξαρτώνται από Mongo/Redis — mock το
  `thread_ticket_map` lookup.
