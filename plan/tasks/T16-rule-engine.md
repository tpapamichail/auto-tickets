# T16 — Rule engine

    Status: done
    Phase: 4
    depends_on: T02, T03, T04, T06
    blocks: T17, T22

## Στόχος

Ντετερμινιστικοί κανόνες, με σειρά, **πρώτο match κερδίζει**. Καθαρά
αρνητικός: μόνο απορρίπτει και ταιριάζει threads. Κανένα ticket δεν
δημιουργείται εδώ (δες `DECISIONS.md` D5).

## Αρχεία

- `src/classification/rules/rule-engine.service.ts`
- `src/classification/rules/*.rule.ts`
- `src/classification/classification.module.ts`
- `src/common/utils/domain-match.ts`
- `src/classification/rules/rule-engine.service.spec.ts`

## Τι να κάνεις

```ts
evaluate(ctx: PipelineContext): Promise<RuleOutcome | null>  // null → πήγαινε στο LLM
```

| # | Συνθήκη | Απόφαση |
|---|---|---|
| 1 | Header `Auto-Submitted` ≠ `no`, ή `Precedence: bulk\|list\|junk`, ή υπάρχει `X-Autoreply`/`X-Autorespond`/`List-Id` | `SKIP` |
| 2 | Sender ταιριάζει με `DROP_SENDERS` (prefix match στο local part) | `SKIP` |
| 3 | `zohoThreadId` υπάρχει στο `thread_ticket_map` | `APPEND_TO_TICKET` |
| 4 | Sender domain σε `BLOCKED_DOMAINS` | `SKIP` |
| 5 | — | `null` → LLM |

**Rule #1 — header parsing.** Τα headers έρχονται από το raw RFC822 του
`getOriginalMessage()` (δες `DECISIONS.md` D7). Parse-άρε **μόνο** το header
block (μέχρι την πρώτη κενή γραμμή), με σωστό χειρισμό folded headers
(γραμμές που ξεκινούν με space/tab συνεχίζουν την προηγούμενη).
Case-insensitive ονόματα.

**Αν το `getOriginalMessage` αποτύχει:** μη σκάσεις και μην κάνεις `SKIP`.
Προχώρα στους υπόλοιπους κανόνες χωρίς headers. Ένα auto-reply που περνά στο
LLM είναι φθηνό λάθος· ένα χαμένο αίτημα δεν είναι.

**`domain-match.ts`** — subdomain-aware: `mailchimp.com` ταιριάζει με
`bounce.mailchimp.com` αλλά **όχι** με `notmailchimp.com`. Πρόσεξε το leading
dot boundary.

## Acceptance

- Unit test ανά κανόνα, θετικό και αρνητικό.
- Test σειράς: μήνυμα που ταιριάζει με #1 **και** #3 → κερδίζει το #1.
- Test folded header (`Precedence:\n\tbulk`) → πιάνεται.
- Test `domain-match`: `notmailchimp.com` **δεν** μπλοκάρεται.
- Test: αποτυχία `getOriginalMessage` → επιστρέφει `null` (πάει στο LLM),
  όχι `SKIP`.
- Test: κενά `BLOCKED_DOMAINS` → κανένα μήνυμα δεν μπλοκάρεται.

## Μην κάνεις

- **Μη δημιουργήσεις κανόνα που επιστρέφει `CREATE_TICKET`** — ο rule engine
  δεν ανοίγει ποτέ ticket (D5).
- Καμία κλήση προς Zoho ή LLM εδώ — μόνο ανάγνωση `thread_ticket_map`.
