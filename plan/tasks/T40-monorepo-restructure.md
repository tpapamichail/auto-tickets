# T40 — Μετατροπή σε pnpm monorepo (`apps/api`)

    Status: done
    Phase: 10
    depends_on: —
    blocks: T41, T43

## Στόχος

Το repo γίνεται pnpm workspace (D21): το υπάρχον NestJS μετακινείται
**αυτούσιο** στο `apps/api`, η ρίζα κρατά μόνο orchestration. Κανένα
`apps/web` και κανένα `packages/shared` εδώ — μόνο η μετακίνηση.

Καθαρά μηχανική αλλαγή, **καμία νέα συμπεριφορά** — εξαιρείται από το
test-first, αλλά τελειώνει μόνο με όλα τα υπάρχοντα tests πράσινα.

## Αρχεία

- `pnpm-workspace.yaml` (νέο): `packages: [apps/*, packages/*]`
- `package.json` (ρίζα): μένει μόνο με scripts delegation και τα devDeps
  που αφορούν τη ρίζα (τίποτα από τα NestJS deps)
- `apps/api/package.json` (νέο, name `@auto-tickets/api`): όλα τα υπάρχοντα
  deps/scripts/jest config του backend
- Μετακίνηση με **`git mv`** (να διατηρηθεί το ιστορικό):
  `src/`, `test/`, `tsconfig.json`, `tsconfig.build.json`, `nest-cli.json`,
  `eslint.config.mjs`, `.env`, `.env.example` → `apps/api/`
- Μένουν στη ρίζα: `docker-compose.yml`, `scripts/`, `plan/`, `docs/`,
  `CLAUDE.md`, `README.md`

## Τι να κάνεις

1. Στήσε το workspace και μετακίνησε το δέντρο με `git mv`.
2. Root scripts — ίδια ονόματα με σήμερα, ώστε καμία συνήθεια και κανένα
   doc να μη σπάσει άμεσα:
   - `test`, `test:watch`, `test:cov`, `test:e2e`, `lint`, `build`,
     `start:dev` → `pnpm --filter @auto-tickets/api <script>`
   - Στο `apps/api/package.json` πρόσθεσε alias `"dev": "nest start --watch"`
     (το Nest έχει μόνο `start:dev`): κάθε workspace package αποκτά
     ομοιόμορφο `dev`, ώστε το root `pnpm dev` του T43
     (`pnpm -r --parallel dev`) να σηκώνει **και** το api — αλλιώς θα
     ξεκινούσε μόνο το web.
   - `test:scripts` → μένει στη ρίζα ως έχει (τα helpers του `scripts/`
     τρέχουν με `node --test`, εκτός jest)
   - `zoho:discover` → `node scripts/zoho-discover.mjs --env-file apps/api/.env`
     (επιβεβαίωσε ότι το flag δουλεύει έτσι· αλλιώς προσάρμοσε το script
     να δέχεται το νέο default path)
3. Έλεγξε ό,τι κάνει resolve με σχετικά paths: jest `rootDir`, ts-jest,
   e2e config (`test/jest-e2e.json`), `tsconfig` paths, coverage output,
   `.gitignore` (dist, coverage — τώρα κάτω από `apps/api/`).
4. Το `docker-compose.yml` δεν έχει volumes προς τον κώδικα — απλώς
   επιβεβαίωσέ το και άφησέ το στη ρίζα.

## Acceptance

- Από τη **ρίζα**: `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm lint`,
  `pnpm test:scripts` — όλα πράσινα, ίδιος αριθμός tests με πριν.
- `pnpm zoho:discover` τυπώνει το usage/discovery χωρίς crash.
- `git log --follow apps/api/src/main.ts` δείχνει το ιστορικό πριν τη
  μετακίνηση.
- Κανένα αρχείο του backend δεν έμεινε στη ρίζα εκτός των ρητά εξαιρεμένων.

## Μην κάνεις

- Καμία αλλαγή σε κώδικα TypeScript πέρα από paths σε config αρχεία.
- Κανένα dependency bump — ίδιες εκδόσεις, μόνο μετακίνηση.
- Μην φτιάξεις `apps/web` ή `packages/shared` — T43 και T41 αντίστοιχα.
- Μην αγγίξεις τα docs (README, runbook, CLAUDE.md) πέρα από το ελάχιστο
  για να μην λένε ψέματα στις εντολές — η πλήρης ενημέρωση είναι το T48.
