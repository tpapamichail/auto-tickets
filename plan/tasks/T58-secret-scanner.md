# T58 — Secret scanner και collapse των log blocks

    Status: done
    Phase: 12
    depends_on: —
    blocks: T59

## Στόχος

Η **στρώση 1** του redaction: μυστικά που δεν είναι «κωδικός δίπλα σε λέξη
κλειδί» — provider tokens, JWT, connection strings, private key blocks — και
το **collapse** των μεγάλων log/stack-trace blocks που είναι το τελευταίο
κομμάτι της στρώσης 0 που λείπει.

Όπως και το T57, αυτό το task **δεν** αγγίζει τον `redactor.ts`. Παράγει
συναρτήσεις που επιστρέφουν **spans** (θέση + μήκος + τύπος). Η σύνδεση και η
επίλυση επικαλύψεων γίνεται στο T59.

## Το πρόβλημα που λύνει

Ο σημερινός `redactor.ts` πιάνει κωδικό **μόνο** όταν υπάρχει λέξη-κλειδί
δίπλα (`password`, `κωδικός`, …). Στο domain του έργου — web hosting, cPanel,
WHM, Plesk — τα πιο επικίνδυνα πράγματα που στέλνουν οι πελάτες δεν έχουν
ετικέτα:

- επικολλημένο `wp-config.php` ολόκληρο
- `.my.cnf` με `password=` σε ini μορφή
- `mysql://user:pass@host/db` σε ένα connection string
- API token του WHM σκέτο σε μια γραμμή
- ένα `-----BEGIN RSA PRIVATE KEY-----` block 40 γραμμών
- 40 γραμμές PHP fatal error με `/home/username/...` paths

Το τελευταίο δεν είναι μυστικό αλλά είναι **θόρυβος**: γεμίζει το prompt,
σπρώχνει το χρήσιμο κείμενο έξω από το `maxContentChars`, και ταξιδεύει
ολόκληρο στο `classification_audit` της Mongo.

## Αρχεία

Νέα, με `.spec.ts` δίπλα (σύμβαση του repo):

- `apps/api/src/common/text/secret-scanner.ts` + `.spec.ts`
- `apps/api/src/common/text/log-collapser.ts` + `.spec.ts`

**Μην αγγίξεις κανένα υπάρχον αρχείο.** Ειδικά **όχι** τον `redactor.ts`
(ανήκει στο T59) και **όχι** τον `normalizer.ts`. Ούτε `plan/`, ούτε
`packages/`, ούτε `apps/web`.

Το T57 γράφει παράλληλα `entropy.ts`, `luhn.ts`, `greek-ids.ts`,
`homoglyphs.ts` — **μην τα δημιουργήσεις και μην τα κάνεις import**. Αν
χρειαστείς εντροπία, άφησέ το στο T59· η στρώση 1β συνδέεται εκεί.

## Τι να κάνεις

### 1. `secret-scanner.ts` — το σχήμα εξόδου

```ts
export type SecretKind = 'secret' | 'key-block';

export interface SecretSpan {
  readonly kind: SecretKind;
  readonly index: number;   // πάνω στο κείμενο που δόθηκε
  readonly length: number;
}

export function findSecrets(text: string): readonly SecretSpan[];
```

Ταξινομημένα κατά `index`. **Ποτέ** την τιμή — ούτε στο return, ούτε σε log.
Το `key-block` ξεχωρίζει από το `secret` γιατί το T59 το χρειάζεται για την
απόφαση `blocked / PRIVATE_KEY`.

Η συνάρτηση δουλεύει πάνω στο **κείμενο όπως δόθηκε**, χωρίς να το
κανονικοποιεί. Τα patterns που χρειάζονται case-insensitive matching το
δηλώνουν με flag `i`.

### 2. Τι πιάνει

**Private/public key blocks** — `-----BEGIN <οτιδήποτε>----- … -----END
<οτιδήποτε>-----`, non-greedy, multiline. Ολόκληρο το block ένα span.
Χωρίς `END` (κομμένο email): πιάσε από το `BEGIN` **μέχρι το τέλος του
κειμένου** — ένα μισό κλειδί είναι εξίσου διαρροή.

**Provider prefixes** — `sk-`, `sk-ant-`, `ghp_`, `gho_`, `github_pat_`,
`AKIA`, `ASIA`, `xox[baprs]-`, `AIza`, `SG.`, `glpat-`, `dop_v1_`. Το token
που ακολουθεί μέχρι whitespace. Απαίτησε **ελάχιστο μήκος** μετά το πρόθεμα
(≥16) ώστε ένα `sk-` μέσα σε πρόταση να μην πιάνεται.

**JWT** — `eyJ` + base64url, τρία μέρη χωρισμένα με τελείες.

**Connection strings με credentials** —
`(mysql|mysqli|postgres|postgresql|mongodb|mongodb\+srv|redis|amqp|ftp|ftps|sftp|ssh)://…:…@`.
Σβήνεται **ολόκληρο** το URL, όχι μόνο ο κωδικός: το host και ο χρήστης
δίνουν στο LLM μηδέν επιπλέον σήμα ταξινόμησης και είναι υποδομή.

**Basic auth σε URL** — `https?://user:pass@host`. Προσοχή να μην πιάσεις
σκέτο `https://host:8080/path` — απαίτησε το `@` μετά το `:` και **πριν** το
πρώτο `/` του path.

**Hosting-specific** — ini/PHP γραμμές που είναι στην πράξη credentials
χωρίς λέξη-κλειδί αναγνωρίσιμη από τη στρώση 1α:
- `define('DB_PASSWORD', '…')` και `define("DB_PASSWORD", "…")` του
  `wp-config.php` — και τα `DB_USER`, `AUTH_KEY`, `SECURE_AUTH_KEY`,
  `LOGGED_IN_KEY`, `NONCE_KEY`, `*_SALT`
- `password=…` / `pass=…` σε ini μορφή (`.my.cnf`) στην αρχή γραμμής
- `whm…api…token`, `cpanel…token`, `plesk…secret` με τιμή δίπλα

Σβήνεται **η τιμή**, η ετικέτα μένει ορατή — ίδια αρχή με το ΑΦΜ του
σημερινού `redactor.ts:167`: το LLM κερδίζει από το να ξέρει *ότι* υπάρχει
`DB_PASSWORD`, χωρίς να μάθει ποιο είναι.

### 3. Τι **δεν** πιάνει

Καμία επικάλυψη με τη στρώση 1α. Ο `redactor.ts` έχει ήδη δουλεμένο
`PASSWORD_PATTERN` με ελληνικές καταλήξεις και `looksLikeSecret` — **μην τον
ξαναγράψεις εδώ και μην τον αντιγράψεις**. Δύο μηχανισμοί για το ίδιο πράγμα
που αποκλίνουν είναι χειρότεροι από έναν.

### 4. `log-collapser.ts` — το κομμάτι της στρώσης 0 που λείπει

```ts
export interface CollapsedLogs {
  readonly text: string;
  readonly collapsedLines: number;
}

export function collapseLogBlocks(text: string, maxLines: number): CollapsedLogs;
```

Ανίχνευση block: **≥3 συνεχόμενες** γραμμές που δείχνουν log/κώδικα —
timestamp στην αρχή, absolute path (`/home/…`, `/var/…`, `/usr/…`),
`at Object.<anonymous>` / `#0 `/ `#1 ` stack frames, `PHP Fatal error`,
`Stack trace:`. Επίσης fenced blocks (` ``` `) και `<pre>`.

Κράτα τις **πρώτες `maxLines`** γραμμές του block, αντικατέστησε το υπόλοιπο
με `[… N γραμμές log/κώδικα παραλείφθηκαν]` — **στα ελληνικά**, όπως όλα τα
μηνύματα του έργου.

Οι πρώτες γραμμές μένουν επίτηδες: το «`PHP Fatal error: Allowed memory size
exhausted`» είναι **ακριβώς** το σήμα που χρειάζεται ο classifier για να
καταλάβει ότι πρόκειται για τεχνικό πρόβλημα και όχι για τιμολόγηση. Οι
επόμενες 37 γραμμές stack frames δεν προσθέτουν τίποτα.

Το `maxLines` είναι **παράμετρος**, όχι σταθερά μέσα στο αρχείο — ο caller
(T59) αποφασίζει.

Η συνάρτηση είναι **pure** και επιστρέφει νέο κείμενο, όχι spans: σε αντίθεση
με τα μυστικά, εδώ αφαιρούμε θόρυβο, δεν λογοκρίνουμε — δεν υπάρχει `hit` να
μετρηθεί, μόνο πλήθος γραμμών.

### 5. Tests — TDD

Γράψε το test, **δες το κόκκινο**, μετά τον ελάχιστο κώδικα. Ένα behavior τη
φορά. Ονόματα στα ελληνικά που περιγράφουν συμπεριφορά, όπως στο υπάρχον
`redactor.spec.ts`.

Τα fixtures με αληθινά emails είναι δουλειά του T60 — εδώ αρκούν στοχευμένα
μικρά inputs ανά pattern.

## Acceptance

- Θετικό **και** αρνητικό test ανά pattern. Υποχρεωτικά αρνητικά:
  - `https://example.com:8080/path` → **κανένα** span (δεν είναι basic auth)
  - `sk-` μέσα σε πρόταση χωρίς token → κανένα span
  - δύο γραμμές log → **δεν** γίνεται collapse (κατώφλι 3)
  - κανονικό ελληνικό κείμενο → κανένα span, κανένα collapse
- Test ότι το κομμένο key block (χωρίς `-----END`) πιάνεται μέχρι το τέλος.
- Test ότι τα spans είναι ταξινομημένα κατά `index` και ότι το `index`/`length`
  δείχνουν **ακριβώς** στο μυστικό — επαλήθευσέ το με `text.slice()` στο test,
  όχι με το μάτι.
- Test ότι το `SecretSpan` **δεν** περιέχει την τιμή σε κανένα πεδίο.
- Test ότι το `collapseLogBlocks` κρατά τις πρώτες `maxLines` και μετρά σωστά
  τις παραλειπόμενες.
- `pnpm test` πράσινο. Δείξε την έξοδο.

## Μην κάνεις

- **Μην αγγίξεις τον `redactor.ts` ή τον `normalizer.ts`** — ανήκουν στο T59.
- Μην δημιουργήσεις `entropy.ts`, `luhn.ts`, `greek-ids.ts`, `homoglyphs.ts` —
  τα γράφει το T57 **παράλληλα** με εσένα, στο ίδιο working tree.
- Καμία runtime dependency. Μόνο Node stdlib.
- Καθόλου `any`. TypeScript strict (D11).
- Καμία κλήση δικτύου, κανένα `fetch`/`http`. Το acceptance του έργου ελέγχει
  ρητά με grep ότι δεν υπάρχει.
- Μη λογγάρεις **ποτέ** το κείμενο, το μυστικό, ή δείγμα τους.
- Μην κάνεις το `maxLines` σταθερά μέσα στο `log-collapser.ts`.
