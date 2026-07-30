# T43 — Σκελετός Nuxt (`apps/web`): shell, proxy, health

    Status: done
    Phase: 10
    depends_on: T40
    blocks: T44, T46, T47

## Στόχος

Το `apps/web` σηκώνεται με Nuxt 4 + Nuxt UI v4 + Pinia (D22): app shell με
πλοήγηση, Nitro proxy που κρατά το bearer token server-side, και health
store με το global banner κατάστασης. Οι σελίδες είναι placeholders — το
περιεχόμενο έρχεται στα T44/T46/T47.

## Αρχεία

- `apps/web/` ολόκληρο (νέο): `nuxt.config.ts`, `package.json`
  (name `@auto-tickets/web`), `app/` (layouts, pages, stores, components),
  `server/api/[...path].ts`, `vitest.config.ts`
- `package.json` (ρίζα): script `dev` = `pnpm -r --parallel dev` — πατά
  στο alias `dev` του api από το T40· επιβεβαίωσε ότι σηκώνονται **και τα
  δύο** (το Nest μόνο του έχει μόνο `start:dev`)
- `pnpm-workspace.yaml`: καμία αλλαγή (το `apps/*` ήδη καλύπτει)

## Τι να κάνεις

### Στήσιμο

- Nuxt 4, `ssr: false`, dev server στη θύρα **3001** (το api έχει την 3000).
- Modules: `@nuxt/ui` (v4 — φέρνει μόνο του Tailwind v4), `@pinia/nuxt`.
- Tests: `vitest` + `@nuxt/test-utils`. Root `pnpm test` **δεν** αλλάζει
  σημασία (μένει το api)· πρόσθεσε root script `test:web`.
- Γλώσσα του UI: ελληνικά, όπως όλο το έργο.

### Nitro proxy — το μόνο μονοπάτι προς το backend

`server/api/[...path].ts`: proxy του `/api/**` προς
`${apiBaseUrl}/**` με `proxyRequest`, προσθέτοντας
`Authorization: Bearer <token>`. runtimeConfig (server-side μόνο):
`apiBaseUrl` (`NUXT_API_BASE_URL`, default `http://localhost:3000`) και
`adminBearerToken` (`NUXT_ADMIN_BEARER_TOKEN`). `apps/web/.env.example`
με τα δύο κλειδιά.

Κανένα fetch από τον browser κατευθείαν στο backend — τα stores μιλούν
πάντα σε `/api/...` του ίδιου origin.

### Shell

- Default layout με sidebar πλοήγησης (Nuxt UI dashboard components):
  Dashboard `/`, Triage `/triage`, Ρυθμίσεις `/settings`,
  Ιστορικό `/history`. Οι τέσσερις σελίδες υπάρχουν ως placeholders —
  ώστε τα T44–T47 να μην αγγίζουν το ίδιο αρχείο πλοήγησης.
- `stores/health.ts` (Pinia): κάνει poll το `/api/health/ready` κάθε 15s.
  Τρεις καταστάσεις: `ok`, `unconfigured` (503 με αιτία ρυθμίσεων — δείξε
  τα ονόματα των κλειδιών που λείπουν), `down` (network error / άλλο 5xx).
- Global banner πάνω από το περιεχόμενο: `unconfigured` → πορτοκαλί με
  link στο `/settings`· `down` → κόκκινο. Στο `ok` δεν φαίνεται τίποτα.

## Acceptance

- Unit tests (TDD για ό,τι έχει λογική): health store — μετάβαση στις
  τρεις καταστάσεις με mocked `$fetch`, εξαγωγή των missing keys από το
  503 payload· helper του proxy — χτίζει σωστό target URL και header.
- `pnpm test:web` πράσινο, `pnpm --filter @auto-tickets/web build` περνά.
- `pnpm dev` από τη ρίζα σηκώνει και τα δύο· με το api κάτω, το web
  δείχνει `down` banner αντί για λευκή σελίδα.
- Το token δεν εμφανίζεται σε κανένα client bundle
  (`grep` στο `.output`/`dist` του web μετά το build).

## Μην κάνεις

- Καμία σελίδα με πραγματικό περιεχόμενο — μόνο shell και placeholders.
- Μην εκθέσεις το `adminBearerToken` σε `public` runtimeConfig.
- Μην προσθέσεις authentication, χρήστες, sessions (D22).
- Μην αγγίξεις το `apps/api` — ούτε για CORS: με το proxy ίδιου origin
  δεν χρειάζεται.
