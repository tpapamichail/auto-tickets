# T46 — Dashboard λειτουργίας

    Status: done
    Phase: 10
    depends_on: T42, T43
    blocks: T48

## Στόχος

Η αρχική σελίδα `/`: με μια ματιά — είναι ζωντανό το σύστημα, τι διάλεξε
τις τελευταίες ώρες, και τι θα έκανε αν δεν ήταν σε shadow mode.

## Αρχεία

- `apps/web/app/pages/index.vue`
- `apps/web/app/stores/dashboard.ts` (+ tests)
- `apps/web/app/components/dashboard/` — `StatusCards.vue`,
  `ShadowReportTable.vue` (+ tests όπου έχει λογική)

## Τι να κάνεις

- Store: `GET /api/admin/stats?hours=…` + `GET /api/admin/shadow-report`,
  auto-refresh κάθε 30s όσο η σελίδα είναι ορατή (σταμάτα το polling σε
  hidden tab). Επιλογέας περιόδου: 24h / 72h / 7d — περνά στο `hours`.
- Κάρτες: σύνολο μηνυμάτων περιόδου, και ανά status — TICKETED, SKIPPED,
  NEEDS_REVIEW (ξεχωριστό βάρος: αυτό είναι η ουρά του ανθρώπου), FAILED
  αν υπάρχει. Δεύτερη σειρά: ανά `decisionPath` (RULE / LLM /
  THREAD_MATCH / FALLBACK) — δείχνει πόσο συχνά χρειάστηκε το μοντέλο.
- Κάθε κάρτα status είναι link προς `/triage?status=…` (τα φίλτρα του
  T47 διαβάζονται από query params — συντονίσου με το συμβόλαιο URL,
  όχι με τα αρχεία του).
- Shadow report: πίνακας με ό,τι δίνει το `GET /admin/shadow-report` —
  διάβασε το πραγματικό shape στο `shadow-report.service.ts`, μην
  υποθέσεις. Αν το σύστημα δεν είναι σε shadow mode, η ενότητα λέει
  ακριβώς αυτό αντί για κενό πίνακα.
- Η κατάσταση health φαίνεται ήδη στο banner του T43 — εδώ μόνο μια
  διακριτική ένδειξη «τελευταία ενημέρωση HH:MM:SS».

## Acceptance

- Store tests: polling ξεκινά/σταματά με την ορατότητα, αλλαγή περιόδου
  ξαναφορτώνει, σφάλμα δικτύου κρατά τα προηγούμενα δεδομένα με ορατή
  ένδειξη «μη ενημερωμένο» — όχι λευκή σελίδα.
- Component test: οι κάρτες δείχνουν τα σωστά counts από mocked store
  και τα σωστά links.
- `pnpm test:web` πράσινο.

## Μην κάνεις

- Μην φέρεις λίστες μηνυμάτων εδώ — μόνο aggregates· η λίστα είναι το T47.
- Μην διαβάσεις το `/metrics` (Prometheus text) — τα νούμερα του UI
  έρχονται από το `/admin/stats` (D23).
- Μην προσθέσεις γραφήματα χρονοσειρών — θέλουν δικό τους endpoint και
  δεν τα ζητά η v1.
