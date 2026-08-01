# T88 — Replay lab: η εκτέλεση του πειράματος ανά μήνυμα

    Status: done
    Phase: 17
    depends_on: T87
    blocks: T90, T91

## Στόχος

Ο πραγματικός `ReplayExecutor` πίσω από το interface του T87: χτίζει το
system prompt από το candidate snapshot, στέλνει το αποθηκευμένο `sentPrompt`
αυτούσιο στο υποψήφιο μοντέλο, ξανατρέχει το decide ως pure συνάρτηση με τα
candidate κατώφλια, και γράφει το `ReplayResult` με το diff.

## Το πρόβλημα που λύνει

Διάβασε **D34**, ενότητες «Τι ξανατρέχει και τι όχι» και «Πλήρης απομόνωση».
Τα δύο λάθη που πρέπει δομικά να αποκλειστούν:

1. Ανάγνωση του replay store της παραγωγής (`findLatestClassification`) —
   θα σύγκρινε το χθες με το χθες.
2. Εγγραφή στο `classification_audit` — θα δηλητηρίαζε το replay store με
   αποφάσεις πειράματος, που το llm stage θα σέρβιρε μετά σε ζωντανά μηνύματα.

## Αρχεία

- `apps/api/src/replay/replay-executor.service.ts` (νέο, + spec —
  αντικαθιστά το stub του T87 στο DI)
- `apps/api/src/replay/replay.module.ts` (**μόνο** η αλλαγή provider)
- `apps/api/src/classification/llm/prompt.ts`,
  `apps/api/src/classification/llm/classifier.service.ts` — **μόνο** exports
  αν κάτι που χρειάζεσαι (builder του system prompt, pure decide, zod parse)
  δεν είναι ήδη εξαγώγιμο· καμία αλλαγή συμπεριφοράς, τα specs τους μένουν
  πράσινα αναλλοίωτα

**Μην αγγίξεις** `llm.stage.ts`, `openrouter.client.ts` (εκτός αν χρειάζεται
export), το triage queue, το `apps/web/`.

## Τι να κάνεις

### 1. Επαναχρησιμοποίηση, όχι αντιγραφή

- System prompt: ο **ίδιος** builder που χρησιμοποιεί ο classifier
  (`buildSystemPrompt` με τις λίστες του candidate snapshot — D20/D28/D31).
  Αν το replay χτίσει δικό του prompt, το πείραμα μετρά άλλο σύστημα.
- User message: το `sentPrompt` **αυτούσιο** — ούτε ξαναχτίσιμο, ούτε
  ξανα-redaction. Byte-for-byte ό,τι στάλθηκε τότε (D30).
- Schema/zod: το ίδιο `classification.schema.ts`, χτισμένο από το candidate
  snapshot (το enum τμημάτων/προτεραιοτήτων του πειράματος).
- Decide: η pure διαδρομή του `decideFromClassification` με τα candidate
  κατώφλια. Χωρίς rule engine — ο rule engine θέλει headers και λίστες που
  δεν είναι μέρος του πειράματος (ρητό όριο του D34: classification-only).

### 2. Απομόνωση

- Κλήση OpenRouter με candidate `model`/`temperature`, μέσα από τον υπάρχοντα
  client αλλά με **δικό του** circuit breaker instance (D34): οι αποτυχίες
  του πειράματος δεν αγγίζουν τον breaker της παραγωγής, και ανοιχτός breaker
  παραγωγής δεν μπλοκάρει το πείραμα. Αν ο breaker του replay ανοίξει, τα
  υπόλοιπα μηνύματα του run γράφονται `failed` με αιτία «breaker ανοιχτός» —
  γρήγορη αποτυχία, όχι 500 timeouts σε σειρά.
- Ο executor **δεν έχει στα dependencies του** τους Zoho clients, το
  `ClassificationAuditRepository` (για εγγραφή) ή τον `LlmClassifierService`
  — η απομόνωση είναι ορατή στον constructor, όχι υπόσχεση σε σχόλιο.
- zod failure του υποψήφιου μοντέλου = αποτέλεσμα πειράματος, όχι σφάλμα:
  γράφεται `ReplayResult` με `error: 'SCHEMA_MISMATCH'` — αυτό ακριβώς θα
  πάθαινε η παραγωγή με αυτό το μοντέλο (D10), και το run υπάρχει για να το
  δείξει **πριν** συμβεί ζωντανά.

### 3. Το diff

`changed` + `changedFields` συγκρίνοντας: `isSupportRequest`, `category`,
`department`, `priority`, `skippedRule`, και το **αποτέλεσμα του decide**
(τελική έκβαση + λόγος) απέναντι στο αποθηκευμένο. Τα confidence συγκρίνονται
ως προς το **αποτέλεσμα** των κατωφλιών, όχι ως αριθμοί — ένα 0.93 → 0.91 με
ίδιο αποτέλεσμα δεν είναι αλλαγή. Το `usage` της νέας κλήσης γράφεται στο
result.

## Acceptance

- Test: το system prompt χτίζεται από το candidate snapshot — αλλαγή λίστας
  τμημάτων του πειράματος αλλάζει το prompt χωρίς να αγγίζει ρυθμίσεις.
- Test: το user message είναι το `sentPrompt` αυτούσιο.
- Test: καμία ανάγνωση `findLatestClassification`, καμία εγγραφή στο
  `classification_audit` (τα mocks το αποδεικνύουν).
- Test: αλλαγή μόνο κατωφλιού (χωρίς κλήση-διαφορά) παράγει σωστό diff μέσω
  του pure decide.
- Test: zod failure → result με `SCHEMA_MISMATCH`, το run συνεχίζει.
- Test: ο breaker του replay είναι ανεξάρτητο instance — άνοιγμά του δεν
  αλλάζει τη συμπεριφορά του classifier της παραγωγής (και αντίστροφα).
- Τα υπάρχοντα specs των `prompt.ts`/`classifier.service.ts` πράσινα
  **αναλλοίωτα**.
- `pnpm test`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην γράψεις δεύτερη υλοποίηση prompt builder, schema ή decide — μόνο
  exports των υπαρχόντων.
- Μην περάσεις το αποτέλεσμα από act/finalize ή οποιονδήποτε Zoho client.
- Μην κάνεις retry πάνω από ό,τι δίνει ήδη ο OpenRouter client — το replay
  είναι πείραμα, οι αποτυχίες του είναι δεδομένα.
- Μην λογγάρεις το `sentPrompt` ή κομμάτια του — ποτέ περιεχόμενο email στα
  logs (καθολικός κανόνας).
- Μην συγκρίνεις confidence ως αριθμούς στο `changedFields`.
