# T03 — Text normalization utils

    Status: done
    Phase: 4
    depends_on: T01
    blocks: T16, T17, T19

## Στόχος

Pure functions: HTML email → καθαρό plain text, χωρίς quoted chains και
signatures, κομμένο στο όριο.

## Αρχεία

- `src/common/text/html-to-text.ts`
- `src/common/text/quote-stripper.ts`
- `src/common/text/signature-stripper.ts`
- `src/common/text/normalizer.ts`
- `src/common/text/*.spec.ts`

## Τι να κάνεις

1. **`htmlToText(html: string): string`** — αφαίρεση tags, decode entities,
   `<br>`/`<p>` → newline, συμπύκνωση >2 συνεχόμενων newlines σε 2.
   Αν το input είναι ήδη plain text, πέρνα το σχεδόν αυτούσιο.
2. **`stripQuotedReply(text: string): string`** — κόψε στο **πρώτο** από:
   - `On … wrote:` (και ελληνικό `Στις … έγραψε:`)
   - `-----Original Message-----`
   - `________________________________` (Outlook divider)
   - γραμμές που ξεκινούν με `>` σε συνεχόμενο block στο τέλος
   - `From: … Sent: … To: …` block
3. **`stripSignature(text: string): string`** — κόψε στο `-- ` (dash-dash-space
   σε δική του γραμμή, RFC 3676). Συντηρητικό: αν το αποτέλεσμα είναι
   κάτω από 20 χαρακτήρες, **επίστρεψε το αρχικό** — καλύτερα λίγο θόρυβος
   παρά χαμένο περιεχόμενο.
4. **`normalize(input, maxChars): NormalizedText`** — ορχηστρώνει τα παραπάνω
   και κόβει σε `maxChars` **κρατώντας την αρχή** του μηνύματος.
   Επίστρεψε και `wasTruncated: boolean`.

## Acceptance

- Unit tests ανά function με πραγματικά δείγματα (ελληνικά **και** αγγλικά).
- Test ότι το `stripSignature` δεν καταστρέφει σύντομο μήνυμα.
- Test ότι το trim κρατά την **αρχή**, όχι το τέλος.
- Test ότι ελληνικοί τόνοι και `π.χ. ΑΦΜ` επιβιώνουν του html-to-text.

## Μην κάνεις

- Μη χρησιμοποιήσεις βαριά dependency για HTML parsing — regex/lightweight
  αρκεί για email bodies. Καμία κλήση δικτύου.
- Μην κάνεις redaction εδώ — είναι το T04.
