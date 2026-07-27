# T01 — Project skeleton & dependencies

    Status: todo
    Phase: 1
    depends_on: —
    blocks: T02, T03, T04, T05

## Στόχος

Το repo να σηκώνεται σε TypeScript strict mode, με όλα τα deps εγκατεστημένα
και τους φακέλους της `ARCHITECTURE.md` να υπάρχουν κενοί.

## Αρχεία

- `tsconfig.json` (τροποποίηση)
- `package.json` (deps)
- `src/**/` (κενοί φάκελοι + `.gitkeep` όπου χρειάζεται)
- `src/app.module.ts`, `src/main.ts` (καθάρισμα scaffold)

## Τι να κάνεις

1. `tsconfig.json`: πρόσθεσε `"strict": true`. Αφαίρεσε
   `"noImplicitAny": false` και `"strictBindCallApply": false` — ακυρώνουν το
   strict. Κράτα `"noFallthroughCasesInSwitch": true`.
2. Εγκατάσταση με **pnpm** (Node 22.17.1, pnpm 10.16.0):
   ```
   @nestjs/config @nestjs/schedule @nestjs/terminus @nestjs/mongoose mongoose
   bullmq ioredis zod nestjs-pino pino pino-http pino-pretty
   openai prom-client
   ```
   dev: `nock` (ή `msw`), `@types/*` όπου χρειάζεται.
3. Διάγραψε `src/app.controller.ts`, `src/app.service.ts`,
   `src/app.controller.spec.ts` — το scaffold "Hello World" δεν χρειάζεται.
4. Δημιούργησε τη δομή φακέλων ακριβώς όπως στο `ARCHITECTURE.md`.
5. `src/main.ts`: bootstrap χωρίς λογική ακόμη (θα επεκταθεί σε T24).

## Acceptance

- `pnpm build` περνά χωρίς σφάλματα.
- `pnpm lint` καθαρό.
- `pnpm test` τρέχει (0 tests, όχι αποτυχία).
- `git status` δεν δείχνει `node_modules` ή `.env`.

## Μην κάνεις

- Μη γράψεις business logic — μόνο σκελετός.
- Μην εγκαταστήσεις ORM πέρα από Mongoose, GraphQL, ή microservices transport.
- Μη δημιουργήσεις Dockerfile / compose / CI workflow (non-goal).
