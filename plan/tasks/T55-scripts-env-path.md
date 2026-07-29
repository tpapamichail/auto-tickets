# T55 — Τα scripts βρίσκουν μόνα τους το `.env`

    Status: done
    Phase: 11
    depends_on: —
    blocks: —

## Στόχος

Το `pnpm smoke` και το `pnpm zoho:discover` να δουλεύουν **χωρίς χειροκίνητο
όρισμα ή export**, από όποιον κατάλογο κι αν τρέξουν.

## Το πρόβλημα που λύνει

Το D21 μετακίνησε το `.env` στο `apps/api/`. Και τα δύο scripts έμειναν να
ψάχνουν στη ρίζα:

- `scripts/smoke-admin-api.mjs:551` — `resolve(process.cwd(), '.env')`. Το
  `pnpm smoke` τρέχει από τη ρίζα, άρα **αποτυγχάνει πάντα** με «Λείπει το
  `ADMIN_BEARER_TOKEN`» εκτός αν κάνεις export μόνος σου. Η τεκμηρίωση
  ισχυριζόταν ότι διαβάζει το `apps/api/.env` — δεν ίσχυε ποτέ.
- `scripts/zoho-discover.mjs:494` — default `--env-file .env`. Δίπλα του
  υπάρχει σχόλιο που **αναγνωρίζει** ότι το `.env` μετακόμισε (T40), αλλά ο
  default δεν ενημερώθηκε· κάθε κλήση χρειάζεται ρητό
  `--env-file apps/api/.env`.

Το `process.cwd()` είναι λάθος άγκυρα: η σχέση `scripts/` → `apps/api/.env`
είναι **σταθερή μέσα στο repo**, ενώ το cwd είναι ό,τι έτυχε.

## Αρχεία

- `scripts/zoho-common.mjs` + `.test.mjs` (νέο — εδώ ζει η `defaultEnvPath`)
- `scripts/smoke-admin-api.mjs` + `.test.mjs`
- `scripts/zoho-discover.mjs` + `.test.mjs`
- `scripts/zoho-attachments-probe.mjs` + `.test.mjs` (ίδιο bug, ίδια λύση)
- `docs/RUNBOOK.md` (η παράγραφος που περιγράφει το workaround)
- `README.md` (αν αναφέρει `--env-file`)

**Μην αγγίξεις** `apps/`, `packages/`, `plan/DECISIONS.md`.

## Τι να κάνεις

### 1. Άγκυρα η θέση του script, όχι το cwd

Νέα **pure, εξαγόμενη** συνάρτηση — σε κάθε script ή, καλύτερα, μία φορά στο
`scripts/zoho-common.mjs` και import στα δύο:

```js
/** Το `.env` του api, με άγκυρα τη θέση του script (D21) — ποτέ το cwd. */
export function defaultEnvPath(scriptUrl) {
  return resolve(dirname(fileURLToPath(scriptUrl)), '..', 'apps', 'api', '.env');
}
```

Είναι καθαρή συνάρτηση συμβολοσειρών — testable χωρίς filesystem.

### 2. Σύνδεση στα δύο scripts

- `smoke-admin-api.mjs`: το `envPath` του `main()` βγαίνει από αυτήν.
- `zoho-discover.mjs`: ο default του `--env-file` βγαίνει από αυτήν. Ρητό
  `--env-file` από τον χρήστη **υπερισχύει πάντα**, και σχετικό path
  εξακολουθεί να επιλύεται ως προς το cwd (ο χρήστης που γράφει
  `--env-file .env.production` εννοεί «εδώ που στέκομαι»).

Το `loadEnv` του `zoho-common.mjs` κάνει `resolve(process.cwd(), file)` —
απόλυτο path περνά ανέπαφο, οπότε **δεν χρειάζεται αλλαγή**. Επιβεβαίωσέ το
με test αντί να το υποθέσεις.

Το `label` του snapshot βγαίνει από `basename(envFile)` — με απόλυτο path
δίνει `.env` → `default`, ίδιο με πριν. Επιβεβαίωσέ το με test: είναι
ακριβώς το είδος σιωπηλής παλινδρόμησης που δεν φαίνεται.

### 3. Μήνυμα σφάλματος που βοηθά

Όταν το αρχείο λείπει, το μήνυμα λέει **ποιο path δοκιμάστηκε**. Ένα
«Δεν βρέθηκε το .env» χωρίς path στέλνει τον αναγνώστη να ψάχνει στη ρίζα —
δηλαδή ακριβώς στο λάθος σημείο που δημιούργησε αυτό το bug.

### 4. Τεκμηρίωση

Το `RUNBOOK.md` περιγράφει σήμερα το workaround (export πριν το `pnpm smoke`).
Αντικατάστησέ το με την αλήθεια: δουλεύει σκέτο. Ίδιο και για κάθε
`--env-file apps/api/.env` που υπάρχει ως υποχρεωτικό στα docs.

## Acceptance

- Test ότι το `defaultEnvPath()` δείχνει σε `apps/api/.env` **ανεξάρτητα από
  το cwd** (άλλαξε `process.cwd` στο test ή πέρασε διαφορετικά urls).
- Test ότι το `resolveToken` προτιμά το `process.env` έναντι του αρχείου
  (υπάρχουσα συμπεριφορά — δεν αλλάζει).
- Test ότι ρητό `--env-file` υπερισχύει του default.
- Test ότι το `label` του snapshot μένει `default` με απόλυτο path.
- **Χειροκίνητη επαλήθευση, και ανάφερέ την:** `pnpm smoke` σκέτο, χωρίς
  export, σε ζωντανό instance. Αν δεν τρέχει instance, πες το ρητά — μην το
  δηλώσεις περασμένο.
- `pnpm test:scripts` πράσινο.

## Μην κάνεις

- Μην βάλεις το path ως σταθερά string στα δύο αρχεία — δύο αντίγραφα που θα
  αποκλίνουν στο επόμενο restructure.
- Μην προσθέσεις εξάρτηση (dotenv κ.λπ.). Τα `scripts/` είναι zero-dep.
- Μην αλλάξεις τη σειρά προτεραιότητας `process.env` → αρχείο.
- Μην αγγίξεις το `apps/api` — το ίδιο το app διαβάζει σωστά το `.env` του.
