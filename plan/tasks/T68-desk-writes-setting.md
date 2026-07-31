# T68 — Ρύθμιση `deskWritesEnabled`: ο διακόπτης των εγγραφών στο Desk

    Status: todo
    Phase: 14
    depends_on: —
    blocks: T69, T70, T71

## Στόχος

Νέα boolean ρύθμιση `deskWritesEnabled` που κόβει **μόνο** τις εγγραφές προς
το Zoho Desk, αφήνοντας τις ετικέτες και τους φακέλους του Zoho Mail να
τρέχουν κανονικά. Τρίτο σκαλί ανάμεσα στο shadow mode και την πλήρη
λειτουργία (D29).

Αυτό το task προσθέτει **μόνο τη ρύθμιση**. Καμία αλλαγή συμπεριφοράς — το
act stage τη διαβάζει στο T69.

## Αρχεία

- `apps/api/src/config/settings.schema.ts` + `.spec.ts`
- `packages/shared/src/settings.ts` (το `SettingKey` union)

**Μην αγγίξεις** `processing/`, `classification/`, `apps/web/`, τους Zoho
clients, το `plan/`.

## Τι να κάνεις

### 1. Η ρύθμιση

Στο `SETTINGS_SCHEMA`, στην ομάδα `pipeline`, **αμέσως μετά** το `shadowMode`
— η γειτνίαση είναι σκόπιμη, οι δύο διαβάζονται μαζί:

```ts
deskWritesEnabled: {
  schema: booleanValue(true),
  env: 'DESK_WRITES_ENABLED',
  group: 'pipeline',
  control: { type: 'boolean' },
  label: 'Εγγραφές στο Zoho Desk',
  help: '...',
  required: false,
  restartRequired: false,
},
```

Το `help` πρέπει να λέει ρητά τι κάνει το `false`: τα μηνύματα ταξινομούνται
και σημαίνονται κανονικά στο Zoho Mail, αλλά **δεν** δημιουργείται ticket.
Χρήσιμο για δοκιμή της διαλογής πριν την πλήρη λειτουργία.

### 2. Default `true`, όχι `false`

Ρητή απόφαση του D29 — μην την «διορθώσεις»: το fail-safe σκέλος το καλύπτει
ήδη το `shadowMode` (default `true`), και μια νέα ρύθμιση με default `false`
θα σταματούσε σιωπηλά τα tickets σε κάθε υπάρχον περιβάλλον στο επόμενο boot.
Ίδιο μοτίβο μετάβασης με το D20/D28: **κενό σημαίνει «όπως πριν»**.

### 3. Το `SettingKey` union

Στο `packages/shared/src/settings.ts`, στην ενότητα «Επεξεργασία», δίπλα στο
`'shadowMode'`.

## Acceptance

- Test: η ρύθμιση υπάρχει στο schema με default `true` όταν λείπει το env.
- Test: `DESK_WRITES_ENABLED=false` στο env δίνει `false` (η υπάρχουσα
  διαδρομή env fallback του T34 — μην τη γράψεις από την αρχή, μόνο
  επιβεβαίωσέ τη με test αν το υπάρχον spec έχει τέτοιο μοτίβο).
- Test: άκυρη τιμή env → default `true` με warning, όπως κάθε άλλη boolean.
- `pnpm test`, `pnpm typecheck`, `pnpm test:web` πράσινα (αγγίζεις το
  `packages/shared`).

## Μην κάνεις

- Μην αγγίξεις το `shadowMode` — ούτε το default του, ούτε το help του.
- Μην προσθέσεις έλεγχο στο readiness gate: η ρύθμιση έχει πάντα έγκυρη
  τιμή, δεν υπάρχει «μη ρυθμισμένη» κατάσταση.
- Μην κάνεις τη ρύθμιση `restartRequired` — αλλάζει ζωντανά, όπως το
  shadow mode.
