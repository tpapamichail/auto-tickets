# T99 — Φίλτρο ανά λόγο στο `GET /admin/messages`

    Status: done
    Phase: 19
    depends_on: T98
    blocks: T100, T101

## Στόχος

Ο χειριστής μπορεί να ρωτήσει «δείξε μου όλα όσα κόπηκαν ως
`AUTO_SUBMITTED`». Ένα νέο query param `reason`, στο μοτίβο των υπαρχόντων
`status` / `decisionPath`. Διάβασε το **D37** στο `plan/DECISIONS.md`.

Δεν αγγίζει UI (T100) ούτε την pipeline.

## Αρχεία

- `packages/shared/src/admin.ts` (`MessageListQuery`)
- `apps/api/src/admin/messages.controller.ts` (`parseMessageListQuery`)
- `apps/api/src/persistence/repositories/processed-message.repository.ts`
  (το φίλτρο της `list`)
- `apps/api/src/persistence/schemas/processed-message.schema.ts` (index)
- τα αντίστοιχα `*.spec.ts` + `apps/api/test/**` αν υπάρχει e2e της λίστας

**Μην αγγίξεις** `apps/web/`, `src/processing/`, `src/classification/`.

## Τι να κάνεις

### 1. Το wire

Στο `MessageListQuery`, δίπλα στο `decisionPath`:

```ts
/** Ο λόγος της απόφασης (D37) — closed enum, όπως τα άλλα δύο. */
readonly reason?: DecisionReason;
```

### 2. Το parsing

Στο `parseMessageListQuery`, με **ακριβώς** το ίδιο zod μοτίβο που ήδη
χρησιμοποιεί το `decisionPath`: άγνωστη τιμή → `422`, όχι σιωπηλή αγνόηση.
Το enum είναι η ένωση `SKIP_REASONS` + `NEEDS_REVIEW_REASONS`.

### 3. Το repository

Το φίλτρο μπαίνει στο υπάρχον `list()` όπως τα άλλα: όταν δίνεται `reason`,
`{ decisionReason: reason }`. Καμία ειδική περίπτωση για `null`.

### 4. Index

Πρόσθεσε index στο `decisionReason` **μόνο** εφόσον τα υπάρχοντα φίλτρα
(`status`, `decisionPath`) έχουν ήδη δικό τους — ακολούθησε ό,τι κάνει το
αρχείο σήμερα, μην εισάγεις νέο μοτίβο. Αν τα υπόλοιπα φίλτρα δεν έχουν
index, μην προσθέσεις ούτε εσύ και γράψε μια γραμμή σχολίου γιατί.

## Acceptance

- Test: `?reason=AUTO_SUBMITTED` επιστρέφει μόνο τα μηνύματα με αυτόν τον
  κωδικό.
- Test: `?reason=LOW_CONFIDENCE` δουλεύει το ίδιο (το φίλτρο δεν είναι μόνο
  για SKIP).
- Test: άγνωστο `reason` → `422` με το υπάρχον σχήμα σφάλματος.
- Test: απουσία `reason` → καμία αλλαγή στο αποτέλεσμα (regression των
  υπαρχόντων φίλτρων).
- Test: `reason` **μαζί** με `status` → τέμνονται, δεν αντικαθιστά το ένα το
  άλλο.
- `pnpm test`, `pnpm test:web`, `pnpm typecheck`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην προσθέσεις φίλτρο για «όσα δεν έχουν λόγο» — δεν το ζήτησε κανείς και
  το `status` ήδη το καλύπτει έμμεσα.
- Μην αλλάξεις τη σημασιολογία των υπαρχόντων φίλτρων.
