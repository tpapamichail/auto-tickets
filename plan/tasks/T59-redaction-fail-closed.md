# T59 — Ενοποίηση στρώσεων, placeholders, fail-closed

    Status: done
    Phase: 12
    depends_on: T57, T58
    blocks: T60

## Στόχος

Να συνδεθούν οι στρώσεις των T57/T58 σε **έναν** redactor με discriminated
union και **fail-closed** συμπεριφορά, και να κλείσει η τρύπα ότι το **subject
φεύγει στο LLM χωρίς redaction**.

Είναι το task που αγγίζει το security boundary. Κάθε αλλαγή εδώ θέλει review.

## Το πρόβλημα που λύνει

**1. Το subject δεν λογοκρίνεται.** Στο `classifier.service.ts:158-163` το body
είναι το `redactedText`, αλλά το `subject` περνά **αυτούσιο** από το
`ctx.summary.subject`. Το `escapeDelimiterLike` στο `prompt.ts:157` είναι άμυνα
σε prompt injection, **όχι** redaction. Ένα «Re: κωδικός cPanel: hunter2» στο
θέμα φεύγει ολόκληρο στο LLM και γράφεται στο `classification_audit`.

**2. Δεν υπάρχει fail-closed.** Σήμερα ο redactor επιστρέφει πάντα κείμενο. Ένα
email που είναι **κατά βάση** ένα SQL dump ή ένα private key σβήνεται μερικώς
και στέλνεται — άχρηστο για ταξινόμηση και επικίνδυνο ταυτόχρονα. Δεν υπάρχει
διαδρομή «μη στείλεις τίποτα».

**3. Το `[REDACTED]` δεν διακρίνει.** Δύο εμφανίσεις του **ίδιου** IBAN και ένας
κωδικός γίνονται όλα `[REDACTED]`. Το μοντέλο δεν μπορεί να δει ούτε τι είδους
δεδομένο έλειψε, ούτε ότι δύο σβησμένες τιμές είναι η ίδια.

## Αρχεία

Υπάρχοντα, τα τροποποιείς:

- `apps/api/src/common/text/redactor.ts` + `redactor.spec.ts`
- `apps/api/src/common/text/normalizer.ts` + `normalizer.spec.ts`
- `apps/api/src/processing/stages/normalize.stage.ts` + `.spec.ts`
- `apps/api/src/processing/pipeline.types.ts`
- `apps/api/src/classification/llm/classifier.service.ts` + `.spec.ts`
- `apps/api/src/processing/stages/decide.stage.ts`
- `packages/shared/src/message.ts`

**Μην αγγίξεις** τα αρχεία των T57/T58 (`luhn.ts`, `greek-ids.ts`,
`homoglyphs.ts`, `entropy.ts`, `secret-scanner.ts`, `log-collapser.ts`) — τα
κάνεις **μόνο** import. Αν κάτι τους λείπει, πες το στην αναφορά· μην το
προσθέσεις εσύ.

**Μην αγγίξεις** `plan/` — ανήκει στο T60. Ούτε `sanitizer.ts`, ούτε
`attachment-policy.ts`.

Επειδή αγγίζεις `packages/shared`, τελειώνεις με **`pnpm test` ΚΑΙ
`pnpm test:web` ΚΑΙ `pnpm typecheck`** πράσινα.

## Τι να κάνεις

### 0. Κατάσταση εισόδου — τι παρέδωσαν τα T57/T58

Και τα δύο ολοκληρώθηκαν, 213 tests πράσινα στο `common/text`, 100% branch
coverage στα predicates. Διαθέσιμα για import:

```
luhn.ts          passesLuhn(digits)                    — μόνο ψηφία
greek-ids.ts     isValidAfm / isValidAmka / isValidIban
                 isValidGreekIdCard / isGreekMobile
homoglyphs.ts    normalizeHomoglyphs(candidate)        — ΜΟΝΟ σε candidate
entropy.ts       shannonEntropy / isHighEntropySecret
secret-scanner.ts findSecrets(text) → readonly SecretSpan[]
                 kind: 'secret' | 'key-block'
log-collapser.ts collapseLogBlocks(text, maxLines) → { text, collapsedLines }
```

> **ΤΟ ΠΙΟ ΠΙΘΑΝΟ ΣΗΜΕΙΟ ΣΙΩΠΗΛΗΣ ΑΠΟΤΥΧΙΑΣ ΣΕ ΑΥΤΟ ΤΟ TASK.**
> Το `fold()` του `redactor.ts` κάνει **lowercase**. Αλλά:
> - το `GREEK_ID_CARD_PATTERN` του `greek-ids.ts` είναι **κεφαλαία,
>   case-sensitive** (`[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ]`)
> - το `normalizeHomoglyphs` χαρτογραφεί **κεφαλαία** λατινικά → κεφαλαία
>   ελληνικά
> - πολλά patterns του `secret-scanner.ts` είναι case-sensitive (`AKIA`,
>   `ASIA`, `eyJ`, `ghp_`)
>
> Αν τους δώσεις **folded** κείμενο, θα επιστρέφουν σιωπηλά `false` / κανένα
> span — δηλαδή **καμία λογοκρισία, χωρίς κανένα σφάλμα**. Αυτό δεν το πιάνει
> κανένα από τα υπάρχοντα tests.
>
> Κανόνας: το `fold()` χρησιμοποιείται **μόνο** για το `PASSWORD_PATTERN`, το
> `AFM_PATTERN` με ετικέτα, το `IBAN_PATTERN` και το `CVV_PATTERN` — δηλαδή
> ό,τι υπάρχει ήδη. Όλα τα νέα δουλεύουν στο **αρχικό** κείμενο. Γράψε
> τουλάχιστον ένα test ανά νέα στρώση που θα **αποτύχει** αν κάποιος περάσει
> folded κείμενο (π.χ. ταυτότητα κεφαλαία μέσα σε πρόταση με πεζά).

**Γνωστή επικάλυψη, μη-blocker:** το `INI_PASSWORD_PATTERN` του
`secret-scanner.ts` (`^[ \t]*pass(?:word)?[ \t]*=`) επικαλύπτεται με το
`PASSWORD_PATTERN` του `redactor.ts` — η λέξη-κλειδί `pass` καλύπτεται και
εκεί. Το σχόλιο του `secret-scanner.ts:118-123` που λέει το αντίθετο είναι
ανακριβές· **μην το διορθώσεις** (δεν αγγίζεις εκείνο το αρχείο), αλλά
βεβαιώσου ότι το `PRIORITY` βάζει το `password` **πριν** το `secret`: το 1α
σβήνει μέχρι το τέλος γραμμής, το ini μόνο ένα token, και θέλουμε να επιβιώνει
το **μεγαλύτερο** span.

### 1. `packages/shared/src/message.ts` — νέος reason

Πρόσθεσε `'CONTENT_BLOCKED_SENSITIVE'` στο `NEEDS_REVIEW_REASONS` (γραμμή 114).
Είναι append σε readonly tuple — καμία migration, το `NeedsReviewReason`
προκύπτει από αυτό.

Έλεγξε με grep αν το `apps/web` εμφανίζει reasons με ελληνική μετάφραση (δες
T54). Αν υπάρχει χάρτης μεταφράσεων, πρόσθεσε και εκεί: «Αποκλείστηκε —
ευαίσθητο περιεχόμενο». Αν δεν υπάρχει, μην φτιάξεις έναν.

### 2. `decide.stage.ts` — στα FALLBACK_REASONS

Το `CONTENT_BLOCKED_SENSITIVE` μπαίνει στο `FALLBACK_REASONS` (γραμμή 41), μαζί
με τα `CONTENT_UNAVAILABLE` / `CONTENT_EMPTY`. Ίδιο σκεπτικό: το LLM **δεν
δούλεψε ποτέ**, άρα `decisionPath: 'FALLBACK'` — δεν είναι «το μοντέλο
δίστασε».

### 3. `redactor.ts` — το νέο σχήμα

```ts
export type RedactionType =
  | 'password' | 'iban' | 'card' | 'afm' | 'cvv'   // υπάρχοντα
  | 'secret' | 'key-block' | 'entropy'             // στρώση 1 (T58 + entropy)
  | 'amka' | 'idcard' | 'phone';                   // στρώση 2 (T57)

export interface RedactionHit {          // αμετάβλητο σχήμα
  readonly type: RedactionType;
  readonly index: number;                // πάνω στο κείμενο εισόδου
  readonly length: number;
}

export type BlockReason =
  | 'PRIVATE_KEY' | 'MULTIPLE_SECRETS' | 'STRUCTURED_DUMP'
  | 'MOSTLY_SENSITIVE' | 'SCAN_ERROR';

export type RedactionResult =
  | { verdict: 'safe';     text: string; hits: readonly RedactionHit[] }
  | { verdict: 'degraded'; text: string; hits: readonly RedactionHit[] }
  | { verdict: 'blocked';  text: null; reason: BlockReason; hits: readonly RedactionHit[] };
```

Το `hits` υπάρχει **και** στο `blocked`: χρειάζεται για μετρικές και για το tag
`contains-credentials` (D6). Ποτέ τιμή σε κανένα πεδίο.

### 4. Placeholders ανά τύπο και τιμή

Αντί για το σκέτο `[REDACTED]`:

| Τύποι | Placeholder |
|---|---|
| `password`, `secret`, `entropy`, `key-block` | `[SECRET_n]` |
| `iban` | `[IBAN_n]` |
| `card` | `[CARD_n]` |
| `cvv` | `[CVV_n]` |
| `afm` | `[AFM_n]` |
| `amka` | `[AMKA_n]` |
| `idcard` | `[IDCARD_n]` |
| `phone` | `[PHONE_n]` |

Τα τέσσερα «μυστικά» μοιράζονται το `SECRET` επίτηδες: το LLM δεν κερδίζει
τίποτα από τη διάκριση «entropy» έναντι «password», και το `[ENTROPY_1]` είναι
χειρότερο σήμα από το `[SECRET_1]`.

**Ίδια τιμή → ίδιο placeholder** μέσα στο ίδιο έγγραφο. Ο μετρητής είναι ανά
prefix. Θα χρειαστείς ένα `Map<string, string>` από τιμή σε placeholder:

> **Αυτό το Map είναι τοπικό στη συνάρτηση και πεθαίνει με το `return`.** Δεν
> επιστρέφεται, δεν αποθηκεύεται, δεν λογγάρεται, δεν μπαίνει σε κανένα πεδίο
> του `RedactionResult`. Γράψε το ως σχόλιο. **Δεν υλοποιείς vault και δεν
> υλοποιείς `rehydrate`** — είναι ρητή απόφαση: το LLM παράγει structured
> schema, όχι κείμενο ticket, και το πλήρες κείμενο πάει ήδη στο Desk μέσω
> `ctx.bodyText`. Ένα `rehydrate` μετά τον `sanitizer.ts` θα ξανάβαζε μυστικά
> σε πεδίο που γράφεται σε εξωτερικό API, με βάση output που ο `sanitizer.ts`
> θεωρεί ρητά untrusted και υπαγορεύσιμο από εχθρικό email.

### 5. Idempotency — ο placeholder guard

Απαίτηση: `redact(redact(x).text)` δεν αλλάζει το κείμενο **και δεν παράγει
νέα hits**.

Χωρίς άμυνα αυτό σπάει: το `password: [SECRET_1]` σε δεύτερο πέρασμα δίνει
`[SECRET_1]` ως τιμή μετά τη λέξη-κλειδί και παράγει νέο hit.

Λύση: **πριν** από κάθε scanning, βρες τα υπάρχοντα placeholders με
`/\[(SECRET|IBAN|CARD|CVV|AFM|AMKA|IDCARD|PHONE)_\d+\]/g` και **εξαίρεσε κάθε
span που επικαλύπτεται μαζί τους**. Το ίδιο μηχανισμό χρησιμοποιεί ήδη ο
`resolveOverlaps` (γραμμή 224) — επέκτεινέ τον, μην γράψεις δεύτερο.

### 6. Σύνδεση των στρώσεων και σειρά

Μέσα στο `redact()`, με τη σειρά:

1. **placeholder guard** — εντόπισε τα προστατευμένα διαστήματα (§5)
2. **στρώση 1** — `findSecrets()` του T58 (key-block, provider tokens, JWT,
   connection strings, wp-config/`.my.cnf`)
3. **στρώση 1α** — το υπάρχον `findPasswords()`, **αμετάβλητο**
4. **στρώση 1β** — entropy: tokenize σε whitespace, `isHighEntropySecret()` του
   T57 ανά token
5. **στρώση 2** — τα checksum predicates του T57. Εδώ αλλάζει ουσιαστικά η
   λογική:
   - **ΑΦΜ**: το `AFM_PATTERN` με ετικέτα **μένει** ως έχει, **και επιπλέον**
     κάθε σκέτη 9άδα ψηφίων ελέγχεται με `isValidAfm()`. Με checksum δεν
     χρειάζεται πια context.
   - **IBAN**: το υπάρχον `IBAN_PATTERN` γίνεται **υποψήφιο**, και περνά μόνο
     αν `isValidIban()`. Αυτό είναι σφίξιμο, όχι χαλάρωση — σήμερα σβήνει
     οτιδήποτε μοιάζει με IBAN.
   - **Κάρτα**: `passesLuhn` πλέον από το `luhn.ts` του T57 — **αφαίρεσε το
     τοπικό αντίγραφο** (γραμμή 140) και κάνε import.
   - **ΑΜΚΑ**: σκέτες 11άδες ψηφίων με `isValidAmka()`.
   - **Ταυτότητα**: `isValidGreekIdCard()` **μόνο με context keyword** δίπλα
     (`ταυτότητα`, `ΑΔΤ`, `Α.Δ.Τ.`, `αστυνομική`) — είναι το μόνο
     αναγνωριστικό χωρίς checksum, όπως το CVV σήμερα.
   - **Κινητό**: `isGreekMobile()`.
6. **resolveOverlaps** — επέκτεινε το `PRIORITY` με τους νέους τύπους.
   `key-block` πρώτο, μετά `secret`, μετά τα υπάρχοντα, `entropy` **τελευταίο**
   (είναι το πιο αδύναμο σήμα και δεν πρέπει να κλέβει span από checksum hit).
7. **fail-closed απόφαση** (§7)
8. **applySpans** με τα νέα placeholders

Το `fold()` παραμένει ο μηχανισμός για τα ελληνικά. Τα patterns των T57/T58
δουλεύουν σε **μη-folded** κείμενο — πρόσεξε ποιο κείμενο δίνεις σε ποιον.
Είναι το πιο πιθανό σημείο λάθους σε αυτό το task.

### 7. Το fail-closed δέντρο απόφασης

Με **αυτή** τη σειρά, και το exception **πρώτο**:

```
exception οπουδήποτε στο scanning  → blocked / SCAN_ERROR
βρέθηκε span τύπου 'key-block'     → blocked / PRIVATE_KEY
distinct secrets ≥ 3               → blocked / MULTIPLE_SECRETS
structured dump                    → blocked / STRUCTURED_DUMP
Σ(span lengths) / text.length > 0.30 → blocked / MOSTLY_SENSITIVE
hits.length > 0                    → degraded
αλλιώς                             → safe
```

- **«distinct secrets»** = πλήθος **μοναδικών τιμών** των τύπων
  `password`/`secret`/`entropy` (γι' αυτό υπάρχει ο χάρτης τιμών του §4). Τρεις
  εμφανίσεις του **ίδιου** κωδικού είναι ένα μυστικό, όχι τρία.
- **structured dump**: SQL (`INSERT INTO`, `CREATE TABLE`, `-- MySQL dump`,
  case-insensitive) **ή** CSV με ≥5 στήλες σε ≥10 γραμμές **ή** συνεχόμενο
  base64 blob > 2KB.
- **ratio**: πάνω στο **κείμενο εισόδου**, πριν την αντικατάσταση — τα
  placeholders έχουν άλλο μήκος και θα νόθευαν το ποσοστό.

Το `try/catch` περιβάλλει **όλο** το scanning. Καμία διαδρομή δεν επιστρέφει
κείμενο εισόδου: σε exception, `text: null`.

**Οι σταθερές μένουν σταθερές στον κώδικα** (`0.30`, `3`, `2048`), με σχόλιο
*γιατί*. **Δεν** γίνονται ρυθμίσεις της Mongo: ένα `blockRedactionRatio: 0.99`
από το UI είναι ακριβώς η τρύπα που κλείνει αυτό το module. Το μόνο ρυθμίσιμο
παραμένει το υπάρχον `maxContentChars` (default 6000, D17) — **μην το
αλλάξεις σε 1200**.

### 8. `normalizer.ts` — NFC και log collapse

Νέα σειρά στο `normalize()`:

```
NFC → htmlToText → stripQuotedReply → stripSignature
    → collapseLogBlocks(·, MAX_LOG_LINES) → trim → truncate(maxChars)
```

- **NFC πρώτο.** Το `String.prototype.normalize('NFC')`. Λόγος: το `fold()` του
  redactor δουλεύει **χαρακτήρα-προς-χαρακτήρα διατηρώντας το μήκος** ώστε τα
  `hits.index` να ισχύουν στο κείμενο εισόδου. Σε NFD (`α` + combining tonos =
  δύο codepoints) αυτό σπάει. Επίσης τα quote markers («Στις … έγραψε:») έχουν
  τονισμένα ελληνικά και δεν θα ταίριαζαν σε NFD. Μία κανονικοποίηση, στην
  αρχή, και όλα τα επόμενα βασίζονται σε αυτήν.
- **collapse πριν το truncate.** Αλλιώς 40 γραμμές stack trace τρώνε το
  `maxContentChars` και σπρώχνουν έξω το χρήσιμο κείμενο.
- `MAX_LOG_LINES = 5`, σταθερά στον κώδικα με σχόλιο.
- Πρόσθεσε `collapsedLogLines: number` στο `NormalizedText` — μετρική, δεν
  αλλάζει απόφαση.

### 9. `normalize.stage.ts` — και το subject

```ts
ctx.bodyText = normalized.text;              // → Desk, πλήρες, ως τώρα
```

Νέα λογική:

- Το **body** περνά από `normalize()` και μετά `redact()`.
- Το **subject** περνά από `redact()` **σκέτο** — όχι από `normalize()`. Είναι
  μία γραμμή από header: δεν έχει HTML, ούτε quotes, ούτε signature, και το
  truncate του body δεν το αφορά.
- Αν **οποιοδήποτε** από τα δύο verdicts είναι `blocked` → όλο το μήνυμα
  θεωρείται blocked. Fail-closed: δεν στέλνουμε το μισό.
- Σε blocked: `ctx.redactedText` και `ctx.redactedSubject` **μένουν
  `undefined`**, και τίθεται `ctx.redactionBlock`.
- `ctx.bodyText` τίθεται **πάντα**, και σε blocked. Ο agent στο Desk πρέπει να
  δει τα πάντα — αυτό δεν αλλάζει ποτέ.

Το log παραμένει **μόνο μεγέθη και πλήθη** (ήδη σωστό στη γραμμή 43).
Πρόσθεσε `verdict` και `blockReason` — είναι enum τιμές, όχι περιεχόμενο.

### 10. `pipeline.types.ts`

```ts
/** Redacted subject — **μόνο** αυτό πάει στο LLM, ποτέ το `summary.subject`. */
redactedSubject?: string;
/** Όταν τίθεται, το κείμενο **δεν** επιτρέπεται να φύγει προς το LLM. */
redactionBlock?: BlockReason;
```

Ενημέρωσε και το σχόλιο του interface (γραμμή 154) που περιγράφει τη διάκριση
`bodyText` / `redactedText` — τώρα είναι τρία πεδία και μια απαγόρευση.

### 11. `classifier.service.ts` — ο έλεγχος και το subject

Στο `run()`, **πρώτος** έλεγχος, **πριν** το `typeof redactedText !== 'string'`
(γραμμή 122):

```ts
if (ctx?.redactionBlock !== undefined) {
  // Κανένα audit: δεν υπήρξε ούτε input προς το LLM ούτε κλήση.
  return needsReview('CONTENT_BLOCKED_SENSITIVE', ctx.redactionBlock);
}
```

Ακολουθεί **αυτούσια** τη σύμβαση των γραμμών 122-135: warn log με τον λόγο
(enum, όχι κείμενο), `NEEDS_REVIEW` χωρίς κλήση, χωρίς audit record.

Στο `buildClassificationPrompt` (γραμμή 158): `subject: ctx.redactedSubject`
αντί για `ctx.summary.subject`. Αν είναι `undefined` ενώ το `redactedText` δεν
είναι, αυτό είναι bug του stage — γύρνα `CONTENT_UNAVAILABLE`, μην στείλεις
το μη-λογοκριμένο ως fallback.

## Acceptance

- **Test ότι καμία διαδρομή δεν επιστρέφει unredacted κείμενο.** Ρητό test:
  για κάθε `BlockReason`, το `text` είναι `null`. Και ένα test με mocked
  εξαίρεση μέσα στο scanning → `SCAN_ERROR`, `text: null`.
- **100% branch coverage στο δέντρο απόφασης** του §7. Νούμερα από
  `pnpm test:cov`, στην αναφορά.
- **Idempotency**: `redact(redact(x).text)` — ίδιο `text` **και** ίδιο πλήθος
  hits, σε τουλάχιστον τρία διαφορετικά inputs (κωδικός, IBAN, μικτό).
- **Ίδια τιμή → ίδιο placeholder**: το ίδιο IBAN δύο φορές → `[IBAN_1]` και
  τις δύο. Δύο **διαφορετικά** → `[IBAN_1]`, `[IBAN_2]`.
- **NFC/NFD**: το ίδιο ελληνικό κείμενο σε NFC και NFD δίνει **ίδιο**
  αποτέλεσμα redaction.
- **Το subject λογοκρίνεται**: test στο `classifier.service.spec.ts` ότι το
  prompt περιέχει το redacted subject και **όχι** το `summary.subject`.
- **Negative, μη-παλινδρόμηση**: τα υπάρχοντα 299 γραμμών tests του
  `redactor.spec.ts` περνούν, **προσαρμοσμένα μόνο στα νέα placeholders**. Αν
  χρειαστεί να αλλάξεις τη *συμπεριφορά* που ελέγχει κάποιο υπάρχον test —
  σταμάτα και ανάφερέ το, μην αλλάξεις το test για να περάσει ο κώδικας.
- `pnpm test`, `pnpm test:web`, `pnpm typecheck` πράσινα. **Δείξε την έξοδο.**
- `grep -rn "fetch\|axios\|http" apps/api/src/common/text/` → κανένα
  αποτέλεσμα. Τρέξ' το και δείξε το.

## Μην κάνεις

- **Μην υλοποιήσεις vault ή `rehydrate`.** Δες §4 — είναι ρητή απόφαση με
  αιτιολογία ασφαλείας.
- Μην κάνεις τις σταθερές του fail-closed ρυθμίσεις της Mongo.
- Μην αλλάξεις το `maxContentChars` από 6000.
- Μην αγγίξεις τα αρχεία των T57/T58 — μόνο import.
- Μην αγγίξεις `plan/` (T60), `sanitizer.ts`, `attachment-policy.ts`.
- Μην προσθέσεις metrics counters — άλλο scope.
- Μη λογγάρεις **ποτέ** κείμενο, μυστικό, τιμή ή δείγμα τους. Μόνο πλήθη,
  μεγέθη και enum τιμές.
- Μην αλλάξεις το `bodyText` — το πλήρες κείμενο πάει στο Desk **πάντα**,
  ακόμα και σε `blocked`.
- Μην προσαρμόσεις test για να περάσει ο κώδικας. Αν ένα test είναι λάθος,
  διόρθωσέ το **ρητά** και εξήγησε γιατί στην αναφορά.
