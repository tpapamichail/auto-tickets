# T41 — `packages/shared`: κοινοί τύποι του wire contract

    Status: done
    Phase: 10
    depends_on: T40
    blocks: T42, T44

## Στόχος

Ένα workspace package `@auto-tickets/shared` με τους τύπους που μοιράζονται
API και UI (D21), ώστε μια αλλαγή στο συμβόλαιο να σπάει **compile** στο
`apps/web`, όχι να ανακαλύπτεται στο runtime.

## Αρχεία

- `packages/shared/package.json` (name `@auto-tickets/shared`),
  `tsconfig.json`, `src/index.ts` + ένα αρχείο ανά θεματική:
  - `src/message.ts` — `ProcessedMessageStatus`, `DecisionPath`,
    `ClassificationResult` (η wire μορφή), review reasons
  - `src/settings.ts` — `DepartmentMapping`, οι τύποι του
    `GET /admin/settings/schema` (groups, control types, metadata),
    `SettingsHistoryEntry`
  - `src/admin.ts` — shapes των admin responses: settings GET/PUT,
    discovery (accounts, folders, organizations, departments, models),
    shadow report
- `apps/api`: αντικατάσταση των τοπικών ορισμών με imports από το shared
  **όπου η αντιστοιχία είναι ένα προς ένα** (π.χ. status enums,
  `DepartmentMapping`, DTO interfaces των admin controllers)

## Τι να κάνεις

1. Build με `tsc` (emit `dist/` + `.d.ts`), `main`/`types` στο `dist` —
   το πιο συμβατό και για το NestJS build και για το Nuxt/Vite. Root
   script `build` χτίζει πρώτα το shared (`pnpm -r build` σέβεται τη
   σειρά εξαρτήσεων του workspace).
2. Οι τύποι γράφονται **από τη σκοπιά του wire** (ό,τι ταξιδεύει ως JSON):
   `Date` πεδία ως ISO strings, όχι `Date` objects.
3. Πηγή αλήθειας για τα settings μένει το zod schema του api
   (`settings.schema.ts`) — το shared **δεν** ξαναγράφει zod, κρατά μόνο
   τα TypeScript types. Όπου γίνεται, το api να ελέγχει τη συμφωνία με
   `satisfies`/type assertion ώστε απόκλιση να σπάει compile.
4. Στο api, κάνε τα imports σταδιακά και μηχανικά — καμία αλλαγή
   συμπεριφοράς, μόνο μετακίνηση δηλώσεων.

## Acceptance

- `pnpm build` (ρίζα) χτίζει shared και api με τη σωστή σειρά.
- `pnpm test`, `pnpm test:e2e` πράσινα — ίδιος αριθμός tests.
- Το api δεν έχει πια δικό του ορισμό για όσα εξήγαγε το shared
  (ένα `grep` για διπλούς ορισμούς π.χ. του `DepartmentMapping`).
- Ένα σκόπιμα λάθος πεδίο σε shared type σπάει το `pnpm build` του api
  (δοκίμασέ το χειροκίνητα, μην το αφήσεις στο repo).

## Μην κάνεις

- Μην μεταφέρεις zod schemas στο shared — μόνο types. Το runtime
  validation μένει στο api (D17/D19).
- Μην αλλάξεις κανένα shape — αν κάτι στο συμβόλαιο φαίνεται λάθος,
  σημείωσέ το στην αναφορά σου, μην το «διορθώσεις» εδώ.
- Μην προσθέσεις τύπους για τα endpoints του T42 — τους προσθέτει το T42.
