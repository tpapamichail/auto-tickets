# T45 — Ιστορικό ρυθμίσεων

    Status: done
    Phase: 10
    depends_on: T44
    blocks: T48

## Στόχος

Η σελίδα `/history`: ποιος άλλαξε τι και πότε — το
`GET /admin/settings/history` σε αναγνώσιμη μορφή, με σαφή απεικόνιση
`from` → `to` και για σύνθετες τιμές (arrays, objects).

## Αρχεία

- `apps/web/app/pages/history.vue`
- `apps/web/app/stores/history.ts` (+ tests)
- `apps/web/app/components/settings/HistoryDiff.vue` (+ tests)
- `apps/web/app/utils/format-setting-value.ts` (+ tests)

## Τι να κάνεις

- Λίστα μεταβολών, νεότερη πρώτη, με pagination αν το endpoint τη δίνει —
  διάβασε πρώτα το πραγματικό response shape στο
  `apps/api/src/admin/settings.controller.ts` (T31/T35), μην υποθέσεις.
- Κάθε εγγραφή: πότε (τοπική ώρα), ποιο κλειδί (το ελληνικό `label` από
  το schema store του T44 — το raw όνομα σε tooltip), origin (η αφετηρία
  του T35 φαίνεται ως «αρχικοποίηση», όχι ως αλλαγή).
- `HistoryDiff`: πρωτόγονα → `παλιό → νέο`· `string-list` → προστέθηκαν /
  αφαιρέθηκαν· `department-mapping-list` → ανά `key` (νέο τμήμα,
  διαγραμμένο, αλλαγμένα πεδία)· άλλο αντικείμενο → μορφοποιημένο JSON
  δίπλα-δίπλα. Ευαίσθητο ή τεράστιο περιεχόμενο δεν υπάρχει εδώ — τα
  secrets δεν περνούν ποτέ από settings (D17).
- Φίλτρο ανά κλειδί (client-side αρκεί για την v1).

## Acceptance

- Tests: format utils για κάθε μορφή τιμής, diff λιστών τμημάτων
  (προσθήκη, διαγραφή, μετονομασία label με ίδιο key), κενό ιστορικό →
  φιλικό empty state.
- Store test: σωστό URL/paging, σφάλμα δικτύου → ορατό μήνυμα, όχι
  σιωπηλά κενή λίστα.
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Μην προσθέσεις endpoint στο api — αν το υπάρχον response δεν φτάνει,
  σημείωσέ το στην αναφορά σου.
- Μην υλοποιήσεις rollback/επαναφορά τιμών — read-only (D23).
