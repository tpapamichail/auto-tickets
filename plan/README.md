# Πλάνο υλοποίησης — Zoho Mail → Zoho Desk AI Triage

## Πώς χρησιμοποιείται

- `DECISIONS.md` — οι κλειδωμένες αποφάσεις. **Διάβασέ το πριν από κάθε task.**
- `ARCHITECTURE.md` — δέντρο αρχείων και service interfaces.
- `tasks/T##-*.md` — ένα αρχείο ανά task, αυτοτελές. Κάθε αρχείο έχει
  `depends_on`, αρχεία που αγγίζει, acceptance criteria, και ρητό «μην κάνεις».

Κάθε task file είναι γραμμένο ώστε να δοθεί αυτούσιο σε subagent μαζί με τα
`DECISIONS.md` + `ARCHITECTURE.md`, χωρίς το ιστορικό της συνομιλίας.

### Κατάσταση

Ενημέρωσε το `Status:` στην κορυφή κάθε task file: `todo` → `in-progress` →
`done`. Ο πίνακας παρακάτω είναι ο κατάλογος· τα αρχεία είναι η αλήθεια.

**Όλα τα T01–T54 είναι `done`** (Φάση 11 κλειστή, 2026-07-29). Το σύστημα είναι
ολοκληρωμένο άκρη σε άκρη: pipeline, admin API, UI χειριστή, και disposition
ανά έκβαση — φάκελος ή ετικέτα Zoho Mail (D24).

**Η Φάση 12 (T57–T60) είναι `done`** (2026-07-30): το redaction ξαναγράφτηκε σε
τέσσερις στρώσεις με fail-closed έκβαση (D25).

**Η Φάση 13 (T63–T67) είναι `done`** (2026-07-30, D28): παραμετροποιήσιμοι
κανόνες τακτοποίησης των SKIPPED — λίστα κανόνων στις ρυθμίσεις, σημασιολογικό
ταίριασμα από το LLM μέσα στην ίδια κλήση, έκβαση (φάκελος/ετικέτα/διαβασμένο)
ανά κανόνα.

**Η Φάση 14 (T68–T71) είναι `done`** (2026-07-31, D29): τρίτο σκαλί λειτουργίας
ανάμεσα στο shadow mode και την πλήρη λειτουργία — η ρύθμιση
`deskWritesEnabled` κόβει μόνο τις εγγραφές στο Zoho Desk, ενώ ετικέτες,
φάκελοι και κανόνες τακτοποίησης τρέχουν κανονικά στο Zoho Mail.

**Η Φάση 15 (T72–T74) είναι `done`** (2026-07-31, D30): το
`classification_audit` κρατά πλέον το `sentPrompt` — το user message αυτούσιο,
όπως στάλθηκε στο μοντέλο — και το Triage Explorer το δείχνει, ώστε τα γνωστά
κενά του redaction (D25) να ελέγχονται σε πραγματικό μήνυμα και όχι μόνο στη
λίστα.

**Το δεύτερο σκέλος της Φάσης 15 (T75–T79) είναι `done`** (2026-07-31, D31): η
προτεραιότητα παύει να είναι σταθερά του κώδικα (D13) και γίνεται λίστα
ρύθμισης `zohoDeskPriorities` — `{key, label, description, zohoPriority}`,
ρυθμίσιμη από τη φόρμα με τις πραγματικές τιμές του picklist του org να
έρχονται από το `GET /admin/discovery/desk/priorities`. **Κενή λίστα σημαίνει
«όπως πριν»**: `Normal | Medium | High` αυτούσια στο Desk, όπως τα όρισε το
D13 — που έτσι γίνεται η προεπιλογή, όχι σφάλμα.

**Η Φάση 16 (T81–T85) είναι `done`** (2026-08-01, D33): το `NEEDS_REVIEW`
αποκτά ενέργειες χειριστή — approve (δημιουργία ticket με τα πεδία της
κρίσης προσυμπληρωμένα), dismiss (κλείσιμο ως SKIPPED) και rerun (φρέσκο
πέρασμα με φρέσκια κρίση LLM). Το read-only του D23 παίρνει τη ρητή εξαίρεση
που το ίδιο προέβλεπε.

**Η Φάση 17 (T86–T91) είναι `done`** (2026-08-01, D34): replay lab — offline
backtest υποψήφιου μοντέλου/θερμοκρασίας/κατωφλιών πάνω στα αποθηκευμένα
`sentPrompt` (D30), σε πλήρη απομόνωση από την παραγωγή (δικός του circuit
breaker, δική του ουρά BullMQ, δύο νέες collections χωρίς καμία εγγραφή προς
Zoho ή προς τα stores της παραγωγής), με πίνακα diff των αποφάσεων που θα
άλλαζαν. Ανεξάρτητη από τη Φάση 16 σε επίπεδο αρχείων (πλην του
`packages/shared/src/index.ts`).

**Η Φάση 18 (T92–T93) είναι `done`** (2026-08-01, D35): ο reaper των
κολλημένων run. Το `409` του T89 έκανε το «κανένα resume/cancel» του D34
καθολικό — ένα run που κόπηκε σε σκληρό τερματισμό πάγωνε ολόκληρο το replay
lab μέχρι χειροκίνητη παρέμβαση στη Mongo. Ο `ReplayReaperService` κλείνει σε
`FAILED` κάθε run χωρίς πρόοδο πάνω από το κατώφλι (15' `RUNNING`, 10'
`PENDING`, cron κάθε 5' → έως 20'/15' πραγματική καθυστέρηση ανίχνευσης), και
ο processor σταματά όταν το run που εκτελεί δεν είναι πια `RUNNING`. Cancel
χειριστή και resume παραμένουν εκτός.

**Η Φάση 19 (T98–T101) είναι `done`** (2026-08-06, D37): ο λόγος κάθε SKIP
και NEEDS_REVIEW γράφεται πλέον στο `processed_messages` (`decisionReason` +
`decisionDetail`), φιλτράρεται στο `GET /admin/messages` και φαίνεται στο
Triage Explorer· χωρίς backfill — τα μηνύματα πριν την αλλαγή δείχνουν `—`.

## Γράφημα εξαρτήσεων

```mermaid
graph TD
  T01[T01 skeleton] --> T02[T02 config]
  T01 --> T03[T03 text utils]
  T01 --> T04[T04 redactor]
  T01 --> T05[T05 schemas]

  T05 --> T06[T06 repositories]
  T02 --> T07[T07 token cipher]
  T02 --> T11[T11 queue]
  T02 --> T18[T18 openrouter client]
  T03 --> T19[T19 prompt + schema]

  T02 --> T08[T08 zoho auth]
  T06 --> T08
  T07 --> T08

  T08 --> T09[T09 mail client]
  T08 --> T10[T10 desk client]

  T11 --> T12[T12 watermark+lock]
  T11 --> T14[T14 claim reaper]
  T06 --> T14
  T11 --> T15[T15 worker skeleton]

  T03 --> T16[T16 rule engine]
  T04 --> T16
  T06 --> T16
  T16 --> T17[T17 fixtures + tests]

  T18 --> T20[T20 classifier]
  T19 --> T20
  T06 --> T20

  T09 --> T13[T13 poller]
  T12 --> T13
  T06 --> T13

  T09 --> T21[T21 act stage]
  T10 --> T21
  T06 --> T21

  T15 --> T22[T22 pipeline wiring]
  T16 --> T22
  T20 --> T22
  T21 --> T22

  T06 --> T23[T23 shadow report]
  T02 --> T24[T24 health/metrics/shutdown]
  T11 --> T24
  T22 --> T25[T25 README + runbook]
```

### Φάση 8 — ρυθμίσεις στη βάση (D17, D18)

```mermaid
graph TD
  T26[T26 settings schema] --> T27[T27 persistence]
  T27 --> T28[T28 SettingsService]
  T28 --> T29[T29 UNCONFIGURED]
  T28 --> T30[T30 snapshot ανά job]
  T29 --> T31[T31 admin API]
```

### Φάση 9 — δρομολόγηση τμήματος (D20)

```mermaid
graph TD
  T37[T37 ρύθμιση τμημάτων] --> T38[T38 επιλογή από LLM]
  T38 --> T39[T39 δρομολόγηση ticket]
```

Σειριακά, όχι παράλληλα: μοιράζονται `pipeline.types.ts` και τρέχουν
`pnpm test` στο ίδιο working tree.

### Φάση 10 — UI σε Nuxt monorepo (D21, D22, D23)

```mermaid
graph TD
  T40[T40 monorepo] --> T41[T41 shared types]
  T40 --> T43[T43 Nuxt skeleton]
  T41 --> T42[T42 read endpoints]
  T41 --> T44[T44 settings form]
  T43 --> T44
  T44 --> T45[T45 settings history]
  T42 --> T46[T46 dashboard]
  T43 --> T46
  T42 --> T47[T47 triage explorer]
  T43 --> T47
  T44 --> T48[T48 docs + ADR sync]
  T45 --> T48
  T46 --> T48
  T47 --> T48
```

Τα T45/T46/T47 γράφουν όλα στο `apps/web` — σειριακά στο ίδιο working
tree, ή παράλληλα μόνο με ξεχωριστά worktrees. Τα ζεύγη api ↔ web
(T41‖T43, T42‖T44) τρέχουν παράλληλα: διαφορετικά packages, διαφορετικά
test commands (`--filter`).

### Φάση 11 — disposition ανά έκβαση: φάκελος ή ετικέτα (D24)

```mermaid
graph TD
  T49[T49 ετικέτες: client + discovery] --> T51[T51 act stage disposition]
  T50[T50 ρυθμίσεις disposition] --> T51
  T49 --> T52[T52 UI: choice + label-select]
  T50 --> T52
  T51 --> T53[T53 docs + ADR sync]
  T52 --> T53
  T52 --> T54[T54 ελληνικά στο ιστορικό]
```

T49 και T50 δεν έχουν κοινά αρχεία (client/discovery έναντι settings
schema/readiness) — παράλληλα. Τα T51 και T52 εξαρτώνται και τα δύο από τα
T49/T50 αλλά αγγίζουν διαφορετικά apps (`apps/api/src/processing` έναντι
`apps/web`) — παράλληλα και αυτά. Το T53 τρέχει τελευταίο, μετά το πράσινο
τέλος και των τεσσάρων· το T54 (`apps/web`) παράλληλα μαζί του, αφού το T53
αγγίζει μόνο `plan`, `docs` και `scripts`.

### Φάση 12 — redaction σε στρώσεις, fail-closed (D25)

```mermaid
graph TD
  T57[T57 checksums, ομόγραφα, entropy] --> T59[T59 ενοποίηση + fail-closed]
  T58[T58 secret scanner + log collapse] --> T59
  T59 --> T60[T60 fixtures, D25, ADR sync]
```

T57 και T58 δεν έχουν κοινά αρχεία (νέα `common/text/*` utils το ένα, νέος
scanner + `log-collapser.ts` το άλλο) — παράλληλα. Το T59 τα ενώνει μέσα στον
`redactor.ts` και αλλάζει το `RedactionResult` σε discriminated union, οπότε
αγγίζει και τους καταναλωτές (`normalize.stage.ts`, `classifier.service.ts`,
`pipeline.types.ts`). Το T60 είναι μόνο fixtures και τεκμηρίωση.

> **Όλα τα τέσσερα έγιναν σε ένα branch** (`feature/T57-pii-redaction-layers`).
> Τα T57/T58 **δεν** έχουν πράσινα tests σε απομόνωση: το T59 αλλάζει τον τύπο
> επιστροφής του `redact()`, άρα τα specs των καταναλωτών μένουν κόκκινα ώσπου
> να τρέξει. Το πράσινο μετράει στο τέλος της φάσης, όχι ανά task.

### Φάση 13 — κανόνες τακτοποίησης των SKIPPED (D28)

```mermaid
graph TD
  T63[T63 ρύθμιση κανόνων + κατώφλι] --> T64[T64 ταίριασμα από το LLM]
  T63 --> T66[T66 UI: λίστα κανόνων]
  T64 --> T65[T65 act stage: έκβαση κανόνα + Mongo]
  T65 --> T67[T67 docs + ADR sync]
  T66 --> T67
```

Το T63 τρέχει μόνο του (θεμέλιο: shared types + settings schema). Τα T64
(`apps/api/src/classification`) και T66 (`apps/web`) δεν έχουν κοινά αρχεία
και διαφορετικά test commands — παράλληλα. Το T65 καταναλώνει το
`skippedRuleKey` που προσθέτει το T64 στο `Decision`, άρα σειριακά μετά. Το
T67 τελευταίο, μετά το πράσινο τέλος όλων.

### Φάση 14 — δοκιμαστική λειτουργία χωρίς tickets (D29)

```mermaid
graph TD
  T68[T68 ρύθμιση deskWritesEnabled] --> T69[T69 act stage + finalize + Mongo]
  T69 --> T70[T70 UI: badge «χωρίς ticket»]
  T69 --> T71[T71 D29 + docs + ADR sync]
  T70 --> T71
```

Αυστηρά σειριακή αλυσίδα: το T68 προσθέτει **μόνο** τη ρύθμιση (καμία αλλαγή
συμπεριφοράς), το T69 βάζει τον guard και το πεδίο `deskWritesEnabled` στο
`processed_messages`, και το T70 το δείχνει στο UI. Το T71 είναι καθαρή
τεκμηρίωση, οπότε στην πράξη έτρεξε **παράλληλα** με το T70: μόνο `.md`
αρχεία, καμία επικάλυψη με το `apps/web`.

### Φάση 15 — το audit κρατά ό,τι έφυγε στο LLM (D30)

```mermaid
graph TD
  T72[T72 sentPrompt: audit + wire] --> T73[T73 UI: τι στάλθηκε αυτούσιο]
  T72 --> T74[T74 D30 + docs + ADR sync]
  T73 --> T74
```

Το T72 μόνο του: αλλάζει σχήμα Mongo, `AuditRecord`, classifier, `toAuditView`
και τον τύπο του wire στο `packages/shared` — το UI δεν έχει τι να δείξει πριν
αυτό. Το T73 αγγίζει **μόνο** το `AuditTimeline.vue` και το spec του. Το T74
είναι καθαρή τεκμηρίωση (μόνο `.md`), οπότε όπως και το T71 της Φάσης 14
έτρεξε **παράλληλα** με το T73 στο ίδιο working tree: καμία επικάλυψη αρχείων.

### Φάση 15, δεύτερο σκέλος — οι προτεραιότητες γίνονται δεδομένα (D31)

```mermaid
graph TD
  T75[T75 ρύθμιση zohoDeskPriorities] --> T76[T76 discovery + validation στο PUT]
  T75 --> T77[T77 δυναμικό enum στο LLM]
  T75 --> T78[T78 μετάφραση key στο act]
  T76 --> T79[T79 UI + τεκμηρίωση + ADR]
  T77 --> T79
  T78 --> T79
```

Τα task files δηλώνουν `Phase: 15` όπως και τα T72–T74 — δεύτερη ομάδα της
ίδιας φάσης, με δική της απόφαση (D31). Το T75 μόνο του: η ρύθμιση είναι το
θεμέλιο και των τριών επόμενων. Τα T76 (discovery + PUT), T77 (schema/prompt)
και T78 (act) δεν έχουν κοινά αρχεία μεταξύ τους. Το T79 κλείνει με το UI
(`apps/web`) και την τεκμηρίωση, αφού υπάρχουν και το endpoint και η
συμπεριφορά που περιγράφει.

### Φάση 16 — ενέργειες χειριστή πάνω σε NEEDS_REVIEW (D33)

```mermaid
graph TD
  T81[T81 θεμέλιο + dismiss] --> T82[T82 approve]
  T81 --> T83[T83 rerun]
  T82 --> T84[T84 UI ενεργειών]
  T83 --> T84
  T82 --> T85[T85 D33 docs + ADR]
  T83 --> T85
  T84 --> T85
```

Το T81 μόνο του: shared τύποι, ίχνος `operatorActions[]`, conditional
μεταβάσεις status, controller με τα τρία routes, και το dismiss πλήρες. Τα
T82 (approve) και T83 (rerun) μοιράζονται τα `actions.module.ts` /
`actions.service.ts` — **σειριακά στο ίδιο working tree, παράλληλα μόνο με
ξεχωριστά worktrees**. Το T84 (`apps/web`) μετά τα endpoints· το T85 είναι
καθαρή τεκμηρίωση (μόνο `.md`) και τρέχει στην πράξη **παράλληλα** με το
T84, όπως τα T71/T74 των προηγούμενων φάσεων.

### Φάση 17 — replay lab (D34)

```mermaid
graph TD
  T86[T86 σχήματα + shared] --> T87[T87 ουρά + lifecycle]
  T87 --> T88[T88 executor πειράματος]
  T87 --> T89[T89 admin API]
  T88 --> T90[T90 UI /replay]
  T89 --> T90
  T88 --> T91[T91 D34 docs + ADR]
  T89 --> T91
  T90 --> T91
```

Το T86 μόνο του (persistence + shared), το T87 πάνω του (ουρά `replay`,
corpus, κύκλος ζωής, executor ως stub). Τα T88 (`apps/api/src/replay/`) και
T89 (`apps/api/src/admin/`) δεν έχουν κοινά αρχεία — **παράλληλα**. Το T90
(`apps/web`) μετά και τα δύο· το T91 (μόνο `.md`) παράλληλα με το T90.

> **Στην πράξη έτρεξαν όλα σειριακά** (2026-08-01). Τα T88/T89 και T90/T91
> δεν έχουν κοινά αρχεία, αλλά τρέχουν όλα `pnpm test` στο ίδιο working tree —
> η ίδια παγίδα που καταγράφηκε για τα T29/T30. Παράλληλα μόνο με ξεχωριστό
> worktree ανά task.

### Φάση 18 — reaper κολλημένων run (D35)

```mermaid
graph TD
  T92[T92 reaper + processor guard] --> T93[T93 D35 docs + ADR]
```

Δύο tasks, σειριακά. Το T92 αγγίζει `apps/api/src/replay/` και το
`replay-run.repository.ts`· το T93 είναι μόνο `.md` και δεν μπορεί να τρέξει
παράλληλα, γιατί το runbook πρέπει να γράψει το **πραγματικό** κατώφλι που
επέλεξε το T92.

### Φάση 19 — ο λόγος της απόφασης γράφεται στη Mongo (D37)

```mermaid
graph TD
  T98[T98 persistence + wire] --> T99[T99 φίλτρο reason]
  T98 --> T100[T100 UI: λεπτομέρεια, λίστα, φίλτρο]
  T99 --> T100
  T99 --> T101[T101 docs + ADR sync]
  T100 --> T101
```

Το T98 μόνο του: τα δύο πεδία στο `processed_messages`, στο shared και στο
`finalize`, χωρίς φίλτρο ούτε UI. Το T99 (`GET /admin/messages` + repository +
index) καταναλώνει τον τύπο `DecisionReason` που πρόσθεσε το T98 — σειριακά
μετά. Το T100 (`apps/web`) εξαρτάται από τα δύο πεδία (T98) και το query
param (T99) για να τα δείξει. Το T101 είναι καθαρή τεκμηρίωση (μόνο `.md`),
μετά το πράσινο τέλος και των τριών.

## Waves — τι τρέχει παράλληλα

Κάθε wave ξεκινά μόνο όταν ολοκληρωθεί το προηγούμενο. Μέσα στο wave, όλα
τα tasks είναι ανεξάρτητα και μπορούν να πάνε σε ταυτόχρονους subagents.

| Wave | Tasks | Σχόλιο |
|---|---|---|
| **1** | T01 | Μόνο του — όλα τα υπόλοιπα εξαρτώνται από το skeleton |
| **2** | T02, T03, T04, T05 | 4 παράλληλα. Χωρίς επικάλυψη αρχείων |
| **3** | T06, T07, T11, T18, T19 | 5 παράλληλα |
| **4** | T08, T12, T14, T15, T16, T20, T23, T24 | 8 παράλληλα — το πλατύτερο wave |
| **5** | T09, T10, T17 | 3 παράλληλα |
| **6** | T13, T21 | 2 παράλληλα |
| **7** | T22 | Ενοποίηση pipeline |
| **8** | T25 | Τεκμηρίωση, μετά το πράσινο E2E |
| **9** | T26 | Ο διαχωρισμός bootstrap ↔ λειτουργικών· όλα κρέμονται από αυτόν |
| **10** | T27 | Mongo |
| **11** | T28 | Ο service — αγγίζει ~13 καταναλωτές, μόνος του |
| **12** | T30 | Snapshot ανά job |
| **13** | T32, T33 | Transactions (μετά το replica set), type-check στα tests |
| **14** | T29 | `UNCONFIGURED` — αναιρεί τα D10/D15 |
| **15** | T34 | Το env fallback δεν διαδιδόταν — βρέθηκε από το T29 |
| **16** | T31 | Admin API — πατά στους ελέγχους του T29 |
| **17** | T37 → T38 → T39 | Δρομολόγηση τμήματος (D20). Σειριακά, όχι παράλληλα |
| **18** | T40 | Μόνο του — μετακινεί όλο το δέντρο στο `apps/api` |
| **19** | T41, T43 | shared/api ↔ web, χωρίς κοινά αρχεία |
| **20** | T42, T44 | backend read-model ↔ φόρμα ρυθμίσεων |
| **21** | T45, T46, T47 | Όλα στο `apps/web` — σειριακά ή ένα worktree το καθένα |
| **22** | T48 | Τεκμηρίωση + συγχρονισμός ADR, μετά το πράσινο τέλος |
| **23** | T49, T50 | Ετικέτες Zoho Mail (client/discovery) ↔ ρυθμίσεις disposition — χωρίς κοινά αρχεία |
| **24** | T51, T52 | Act stage (`apps/api/src/processing`) ↔ UI (`apps/web`) — διαφορετικά apps |
| **25** | T53, T54 | Τεκμηρίωση/script (`plan`, `docs`, `scripts`) ↔ ελληνικά στο ιστορικό (`apps/web`) |
| **26** | T57, T58 | Νέα utils checksum/entropy ↔ secret scanner + log collapse — χωρίς κοινά αρχεία |
| **27** | T59 | Ενοποίηση στρώσεων στον `redactor.ts` — αλλάζει τύπο, αγγίζει καταναλωτές, μόνο του |
| **28** | T60 | Fixtures αληθινών emails, D25, ADR sync — μετά το πράσινο τέλος της φάσης |
| **29** | T63 | Ρύθμιση `zohoMailSkippedRules` + κατώφλι — θεμέλιο της Φάσης 13, μόνο του |
| **30** | T64, T66 | LLM ταίριασμα (`apps/api`) ↔ UI λίστας κανόνων (`apps/web`) — χωρίς κοινά αρχεία |
| **31** | T65 | Act stage + finalize + Mongo — καταναλώνει το `Decision` του T64 |
| **32** | T67 | Τεκμηρίωση + ADR sync, μετά το πράσινο τέλος της φάσης |
| **33** | T68 | Η ρύθμιση `deskWritesEnabled` — θεμέλιο της Φάσης 14, χωρίς αλλαγή συμπεριφοράς |
| **34** | T69 | Act stage, finalize, `processed_messages`, admin API — η αλλαγή συμπεριφοράς |
| **35** | T70, T71 | Badge στο Triage Explorer (`apps/web`) ↔ D29 + docs (μόνο `.md`) — χωρίς κοινά αρχεία |
| **36** | T72 | Το `sentPrompt` στο audit, στο σχήμα και στο wire — θεμέλιο της Φάσης 15, μόνο του |
| **37** | T73, T74 | `AuditTimeline` (`apps/web`) ↔ D30 + docs (μόνο `.md`) — χωρίς κοινά αρχεία |
| **38** | T75 | Η ρύθμιση `zohoDeskPriorities` — θεμέλιο του D31, μόνο του |
| **39** | T76, T77, T78 | Discovery + PUT validation ↔ enum/prompt του LLM ↔ `resolvePriority` στο act — χωρίς κοινά αρχεία |
| **40** | T79 | UI της λίστας (`apps/web`), ιστορικό, τεκμηρίωση και ADR — μετά το πράσινο τέλος της φάσης |
| **41** | T81 | Θεμέλιο ενεργειών + dismiss — shared τύποι, μεταβάσεις, controller· μόνο του |
| **42** | T82, T83 | approve ↔ rerun — κοινά `actions.module.ts`/`actions.service.ts`: σειριακά, ή ξεχωριστά worktrees |
| **43** | T84, T85 | UI ενεργειών (`apps/web`) ↔ D33 docs (μόνο `.md`) — χωρίς κοινά αρχεία |
| **44** | T86 | Collections `replay_runs`/`replay_results` + shared τύποι — θεμέλιο της Φάσης 17, μόνο του |
| **45** | T87 | Ουρά `replay`, corpus, preview, κύκλος ζωής — executor ως stub, μόνο του |
| **46** | T88, T89 | Executor πειράματος (`apps/api/src/replay/`) ↔ admin API (`apps/api/src/admin/`) — χωρίς κοινά αρχεία |
| **47** | T90, T91 | UI `/replay` (`apps/web`) ↔ D34 docs (μόνο `.md`) — χωρίς κοινά αρχεία |
| **48** | T92 | Ο reaper των κολλημένων run + ο έλεγχος εγκατάλειψης στον processor — μόνο του |
| **49** | T93 | D35 + runbook + ADR sync — μετά το T92, γιατί γράφει το πραγματικό κατώφλι |
| **50** | T98 | `decisionReason` + `decisionDetail`: persistence και wire — θεμέλιο της Φάσης 19, μόνο του |
| **51** | T99 | Φίλτρο `reason` στο `GET /admin/messages` — καταναλώνει τον τύπο του T98 |
| **52** | T100 | Triage Explorer: λεπτομέρεια, λίστα, φίλτρο (`apps/web`) — μετά τα πεδία (T98) και το query param (T99) |
| **53** | T101 | Τεκμηρίωση Φάσης 19 + ADR sync (D37), μετά το πράσινο τέλος όλων |

> Τα T29/T30 σχεδιάστηκαν παράλληλα αλλά έτρεξαν σειριακά: δεν έχουν κοινά
> αρχεία, όμως τρέχουν και τα δύο `pnpm test` στο ίδιο working tree, οπότε
> ένα προσωρινά κόκκινο test του ενός παραπλανά τον άλλον. Παράλληλα μόνο με
> ξεχωριστό worktree.

> Το T16 (rule engine) εξαρτάται από T02/T03/T04/T06 — όλα έτοιμα στο τέλος
> του wave 3, γι' αυτό μπαίνει στο wave 4 παρότι ανήκει στη «Φάση 4».
> Τα waves είναι εξαρτησιακά, όχι φασικά.

## Κατάλογος tasks

| # | Task | Φάση | depends_on |
|---|---|---|---|
| T01 | Project skeleton & dependencies | 1 | — |
| T02 | Env schema (zod) & config module | 1 | T01 |
| T03 | Text normalization utils | 4 | T01 |
| T04 | Redactor | 4 | T01 |
| T05 | Mongo schemas & indexes | 1 | T01 |
| T06 | Repositories | 1 | T05 |
| T07 | Token cipher (AES-256-GCM) | 2 | T02 |
| T08 | Zoho auth service | 2 | T02, T06, T07 |
| T09 | Zoho Mail client | 2 | T08 |
| T10 | Zoho Desk client | 2 | T08 |
| T11 | Queue module (BullMQ) | 3 | T02 |
| T12 | Watermark store & distributed lock | 3 | T11 |
| T13 | Poller service | 3 | T06, T09, T12 |
| T14 | Claim reaper | 3 | T06, T11 |
| T15 | Worker skeleton (no-op) | 3 | T11 |
| T16 | Rule engine | 4 | T02, T03, T04, T06 |
| T17 | Email fixtures & tests (≥15) | 4 | T03, T04, T16 |
| T18 | OpenRouter client + boot verification | 5 | T02 |
| T19 | Prompt, zod schema, injection defenses | 5 | T03 |
| T20 | Classifier service + audit | 5 | T06, T18, T19 |
| T21 | Act stage + shadow guard | 6 | T06, T09, T10 |
| T22 | Pipeline wiring & finalize | 6 | T15, T16, T20, T21 |
| T23 | Admin shadow-report endpoint | 6 | T02, T06 |
| T24 | Health, metrics, graceful shutdown | 7 | T02, T11 |
| T25 | README & runbook | 7 | T22 |
| T26 | Settings schema — bootstrap ↔ λειτουργικές | 8 | — |
| T27 | `app_settings` + `settings_history` | 8 | T26 |
| T28 | `SettingsService` — Mongo → env → default | 8 | T26, T27 |
| T29 | Κατάσταση `UNCONFIGURED` + readiness | 8 | T28 |
| T30 | Snapshot ρυθμίσεων ανά job | 8 | T28 |
| T31 | Admin API: ρυθμίσεις + discovery | 8 | T28, T29 |
| T32 | Ατομική αποθήκευση ρυθμίσεων με transaction | 8 | T27 |
| T33 | Type-check και στα tests | 8 | T30 |
| T34 | Διάδοση του env fallback στις λειτουργικές | 8 | T29 |
| T35 | Αφετηρία ιστορικού + προσβασιμότητα orgs | 8 | T31 |
| T36 | `pnpm smoke` — έλεγχος admin API σε ζωντανό περιβάλλον | 8 | T35 |
| T37 | Ρύθμιση αντιστοίχισης τμημάτων | 9 | T28, T31 |
| T38 | Το LLM επιλέγει τμήμα | 9 | T37 |
| T39 | Δρομολόγηση του ticket στο τμήμα | 9 | T37, T38 |
| T40 | Μετατροπή σε pnpm monorepo (`apps/api`) | 10 | — |
| T41 | `packages/shared`: κοινοί τύποι wire contract | 10 | T40 |
| T42 | Read-only endpoints: μηνύματα, λεπτομέρεια, στατιστικά | 10 | T41 |
| T43 | Σκελετός Nuxt (`apps/web`): shell, proxy, health | 10 | T40 |
| T44 | Φόρμα ρυθμίσεων: schema-driven, discovery, PUT | 10 | T41, T43 |
| T45 | Ιστορικό ρυθμίσεων | 10 | T44 |
| T46 | Dashboard λειτουργίας | 10 | T42, T43 |
| T47 | Εξερεύνηση triage: λίστα και λεπτομέρεια | 10 | T42, T43 |
| T48 | Τεκμηρίωση, runbook, συγχρονισμός ADR | 10 | T44, T45, T46, T47 |
| T49 | Ετικέτες Zoho Mail: client και discovery | 11 | — |
| T50 | Ρυθμίσεις: disposition ανά απόφαση και ετικέτες | 11 | — |
| T51 | Act stage: έκβαση αντί για μετακίνηση | 11 | T49, T50 |
| T52 | UI: control κλειστών επιλογών και λίστα ετικετών | 11 | T49, T50 |
| T53 | Τεκμηρίωση, ADR και discover script για τις ετικέτες | 11 | T51, T52 |
| T54 | Το ιστορικό δείχνει τις επιλογές στα ελληνικά | 11 | T52 |
| T57 | Checksum validators, ομόγραφα, entropy | 12 | — |
| T58 | Secret scanner και collapse των log blocks | 12 | — |
| T59 | Ενοποίηση στρώσεων, placeholders, fail-closed | 12 | T57, T58 |
| T60 | Fixtures αληθινών emails, D25, ADR sync | 12 | T59 |
| T63 | Ρύθμιση κανόνων τακτοποίησης SKIPPED + κατώφλι | 13 | — |
| T64 | Το LLM ταιριάζει κανόνα τακτοποίησης | 13 | T63 |
| T65 | Act stage: έκβαση κανόνα, `skippedRuleKey` στη Mongo | 13 | T63, T64 |
| T66 | UI: λίστα κανόνων στη φόρμα ρυθμίσεων | 13 | T63 |
| T67 | Τεκμηρίωση Φάσης 13, ADR sync | 13 | T65, T66 |
| T68 | Ρύθμιση `deskWritesEnabled` — ο διακόπτης των εγγραφών στο Desk | 14 | — |
| T69 | Act stage: καμία εγγραφή στο Desk, κανονική έκβαση στο Mail | 14 | T68 |
| T70 | UI: το μήνυμα που δεν έγινε ticket φαίνεται ως τέτοιο | 14 | T69 |
| T71 | D29 και τεκμηρίωση των τριών σκαλιών, ADR sync | 14 | T69, T70 |
| T72 | Το audit κρατά αυτούσιο ό,τι έφυγε στο LLM (`sentPrompt`) | 15 | — |
| T73 | Το Triage Explorer δείχνει τι στάλθηκε στο μοντέλο | 15 | T72 |
| T74 | D30 και τεκμηρίωση του τι κρατά το audit, ADR sync | 15 | T72, T73 |
| T75 | Ρύθμιση αντιστοίχισης προτεραιοτήτων (`zohoDeskPriorities`) | 15 | — |
| T76 | Discovery και επικύρωση των προτεραιοτήτων του Desk | 15 | T75 |
| T77 | Δυναμικό enum προτεραιότητας στο LLM schema | 15 | T75 |
| T78 | Μετάφραση προτεραιότητας στο act stage | 15 | T75 |
| T79 | Το UI και η τεκμηρίωση των προτεραιοτήτων, ADR | 15 | T75, T76, T77, T78 |
| T81 | Θεμέλιο ενεργειών χειριστή + dismiss | 16 | — |
| T82 | Approve: το NEEDS_REVIEW γίνεται ticket | 16 | T81 |
| T83 | Rerun: φρέσκο πέρασμα με φρέσκια κρίση | 16 | T81 |
| T84 | UI: οι ενέργειες στο Triage Explorer | 16 | T81, T82, T83 |
| T85 | D33 και τεκμηρίωση των ενεργειών, ADR sync | 16 | T82, T83, T84 |
| T86 | Replay lab: σχήματα Mongo και shared τύποι | 17 | — |
| T87 | Replay lab: ουρά, corpus, κύκλος ζωής | 17 | T86 |
| T88 | Replay lab: εκτέλεση πειράματος ανά μήνυμα | 17 | T87 |
| T89 | Replay lab: admin API | 17 | T87 |
| T90 | Replay lab: UI του πειράματος | 17 | T88, T89 |
| T91 | D34 και τεκμηρίωση του replay lab, ADR sync | 17 | T88, T89, T90 |
| T92 | Replay lab: reaper κολλημένων run | 18 | T87, T89 |
| T93 | D35 και τεκμηρίωση του reaper, ADR sync | 18 | T92 |
| T98 | `decisionReason` + `decisionDetail`: persistence και wire | 19 | — |
| T99 | Φίλτρο ανά λόγο στο `GET /admin/messages` | 19 | T98 |
| T100 | Ο λόγος στο Triage Explorer: λεπτομέρεια, λίστα, φίλτρο | 19 | T98, T99 |
| T101 | Τεκμηρίωση του D37 και συγχρονισμός ADR | 19 | T98, T99, T100 |

## Ανοιχτά blockers

| Blocker | Επηρεάζει | Κατάσταση |
|---|---|---|
| Λίστα κατηγοριών για το `category` enum | T19 | **Λύθηκε** 2026-07-27 (D4) |
| `ZOHO_MAIL_REVIEW_FOLDER_ID`, `ZOHO_MAIL_TICKETED_FOLDER_ID`, `ZOHO_MAIL_SKIPPED_FOLDER_ID` | smoke test | **Λύθηκε** 2026-07-29: οι τρεις φάκελοι δημιουργήθηκαν με `--create-folders` και τα IDs επαληθεύονται από το readiness (`settings: up`). **Ενημέρωση (D24, T50):** δεν είναι πια στατικά υποχρεωτικά — απαιτούνται μόνο όταν το αντίστοιχο `ZOHO_MAIL_*_DISPOSITION` είναι `move`/`both`. Με το προεπιλεγμένο `move` παντού η ισχύουσα κατάσταση δεν αλλάζει. |
| `OPENROUTER_MODEL` slug | T18 boot check | **Λύθηκε** 2026-07-28: `google/gemma-4-26b-a4b-it:free` (το αρχικό δεν είχε `structured_outputs`) |
| Ανάγνωση λίστας ετικετών Zoho Mail (`GET /admin/discovery/mail/labels`) | discovery, `pnpm zoho:discover` | **Ανοιχτό**: το σημερινό `ZOHO_MAIL_REFRESH_TOKEN` απαντά `401 INVALID_OAUTHSCOPE` (D24) — αναμενόμενο μέχρι νέο *Generate Code* με το scope ανάγνωσης ετικετών. Δεν εμποδίζει τίποτα άλλο: η **εφαρμογή** ετικέτας δουλεύει με το υπάρχον `ZohoMail.messages.UPDATE`. |

Ένα ανοιχτό blocker, και δεν εμποδίζει καμία ροή: το scope ανάγνωσης ετικετών.
Όσο λείπει, το dropdown επιλογής ετικέτας δείχνει σφάλμα και το id
επικολλάται με το χέρι — η **εφαρμογή** της ετικέτας δουλεύει κανονικά.

Ό,τι άλλο απομένει πριν το production είναι λειτουργικό, όχι τεχνικό: η
μετάβαση από το demo Desk org στο production (D14) — δες «Τι λείπει πριν το
πρώτο πραγματικό τρέξιμο» στο `README.md` της ρίζας.

## Discovery script

`scripts/zoho-discover.mjs` (`pnpm zoho:discover`) — μηδέν dependencies,
τρέχει και πριν το T01. Μαζεύει account/folder/label/org/department IDs **και
το picklist `priority` του org** (η ίδια πηγή που παρήγαγε το D13 και
τροφοδοτεί σήμερα το `GET /admin/discovery/desk/priorities`, D31), τυπώνει
έτοιμες γραμμές `.env`, και γράφει snapshot στο `.zoho-discovery/`.

Η ανάγνωση ετικετών (T53, D24) ακολουθεί το ίδιο pattern με τους φακέλους —
**χωρίς** αντίστοιχο `--create-labels` (D15 λέει ότι δεν δημιουργούμε
φακέλους, και η ίδια απόφαση δεν πάρθηκε ποτέ ρητά για ετικέτες). Το
σημερινό token δεν έχει το scope ανάγνωσης (`401 INVALID_OAUTHSCOPE`) — το
script το τυπώνει ως χρήσιμη προειδοποίηση, χωρίς να ρίξει τη σάρωση
φακέλων που ήδη έγινε.

```
pnpm zoho:discover                          # discovery + snapshot
pnpm zoho:discover --exchange-code <code> --service MAIL   # code → refresh token
pnpm zoho:discover --create-folders         # φτιάχνει Review/Ticketed/Skipped (D15, D16)
pnpm zoho:discover --folder support         # ψάχνει στους 227 φακέλους
pnpm zoho:discover --org 660405058          # συγκεκριμένο Desk org
pnpm zoho:discover --all-orgs               # σάρωση όλων των orgs
pnpm zoho:discover --env-file apps/api/.env.production
node scripts/zoho-discover.mjs --diff demo.json production.json
```

Το script τρέχει από τη ρίζα και διαβάζει `apps/api/.env` (D21).

Το Desk περιορίζεται μόνο του στο `ZOHO_DESK_ORG_ID` του env — το token
καλύπτει συνήθως ένα org, οπότε η σάρωση όλων παράγει `OAUTH_ORG_MISMATCH`
στα υπόλοιπα. Τα pure helpers έχουν tests: `pnpm test:scripts`.

Το `--diff` είναι ο μηχανισμός μετάβασης demo → production (D14): δείχνει
ποια IDs, departments και ticket fields άλλαξαν.

## Κανόνες για κάθε subagent

1. Διάβασε `plan/DECISIONS.md` και `plan/ARCHITECTURE.md` πριν γράψεις κώδικα.
2. Μην αγγίξεις αρχεία εκτός της λίστας `files` του task σου.
3. Το task τελειώνει με **πράσινα tests**, όχι με «γράφτηκε ο κώδικας». Ποια
   tests: `pnpm test` για το `apps/api`, `pnpm test:web` για το `apps/web`, και
   τα δύο όταν το task αγγίζει και τα δύο ή το `packages/shared`.
4. Μην υλοποιήσεις τίποτα από τα non-goals (ενότητα 9 του meta-prompt):
   multi-tenancy, απαντήσεις σε πελάτες, attachments, Docker/K8s, CI,
   επιπλέον caching.

   > **Αναθεώρηση με τη Φάση 8.** Το «web UI» έπαψε να είναι non-goal: το
   > UI έρχεται σε επόμενη φάση, σε Nuxt monorepo. Η Φάση 8 χτίζει **μόνο**
   > το API πάνω στο οποίο θα πατήσει — κανένα task της δεν γράφει frontend.
   > Το «επιπλέον caching» δεν καλύπτει το TTL cache του `SettingsService`,
   > που είναι ρητή απόφαση (D17).
   >
   > **Αναθεώρηση με τη Φάση 10.** Το UI χτίζεται πλέον εδώ (T40–T48,
   > D21–D23). Παραμένουν non-goals: authentication χρηστών στο web
   > (D22), οποιαδήποτε ενέργεια πάνω σε μηνύματα από το UI και ζωντανές
   > κλήσεις Zoho ανά προβολή (D23).
   >
   > Το multi-tenancy **παραμένει** non-goal: η αποθήκευση ρυθμίσεων είναι
   > single-tenant by design (ένα singleton document).
5. Σε κάθε αμφιβολία για συμπεριφορά: **`NEEDS_REVIEW`, ποτέ σιωπηλή απόρριψη.**
