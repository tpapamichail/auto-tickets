# T54 — Το ιστορικό δείχνει τις επιλογές στα ελληνικά

    Status: done
    Phase: 11
    depends_on: T52
    blocks: —

## Στόχος

Μια μεταβολή σε ρύθμιση τύπου `choice` διαβάζεται σήμερα στο ιστορικό ως
`move → label`. Πρέπει να διαβάζεται με τα ίδια ελληνικά που βλέπει ο
χειριστής στη φόρμα: «Μετακίνηση σε φάκελο → Ετικέτα στη θέση του».

## Το πρόβλημα που λύνει

Το `HistoryDiff.vue` δέχεται `controlType?: string` — **μόνο τον τύπο**. Τα
ελληνικά ζουν στο `control.options[].label`, που δεν φτάνει ποτέ εκεί, οπότε
το `formatPrimitive` τυπώνει την ωμή τιμή.

Η φόρμα και το ιστορικό πρέπει να λένε το ίδιο πράγμα με τα ίδια λόγια, από
**μία** πηγή: το ίδιο `control` που ορίζει το widget.

## Αρχεία

- `apps/web/app/utils/format-setting-value.ts` + `.spec.ts`
- `apps/web/app/components/settings/HistoryDiff.vue` + `.spec.ts`
- `apps/web/app/pages/history.vue`

**Μην αγγίξεις** το `apps/api` ή το `packages/shared`.

## Τι να κάνεις

### 1. Το prop γίνεται ολόκληρο το control

`HistoryDiff`: `controlType?: string` → `control?: SettingControl`. Το
`history.vue` περνά ήδη `fieldOf(change.key)?.control.type` — δώσε του
`fieldOf(change.key)?.control`.

Ένα πρόσθετο `controlOptions?` prop δίπλα στο `controlType` θα ήταν δύο
props που πρέπει πάντα να ταξιδεύουν μαζί — δηλαδή ένα, χωρισμένο στα δύο.

Το `shapeOf()` παίρνει τότε `control?.type`. Η υπογραφή του **δεν** αλλάζει:
δέχεται ήδη `string | undefined` και είναι σωστή έτσι — χρησιμοποιείται και
για κλειδιά που το τρέχον schema δεν αναγνωρίζει.

### 2. Χαρτογράφηση τιμής → ελληνικό

Νέα εξαγόμενη συνάρτηση στο `format-setting-value.ts`:

```ts
/** Το ελληνικό μιας τιμής `choice`· η ίδια η τιμή όταν δεν αναγνωρίζεται. */
export function formatChoice(value: unknown, control?: SettingControl): string
```

**Fallback στην ωμή τιμή, ποτέ κενό.** Το ιστορικό κρατά τιμές που γράφτηκαν
με παλιότερο schema: μια επιλογή που καταργήθηκε πρέπει να φαίνεται ως ό,τι
ήταν, όχι να εξαφανίζεται. Ίδιο σκεπτικό με το «μάντεψε από το σχήμα» του
`shapeOf` για άγνωστα κλειδιά.

Σύνδεσέ το στη διαδρομή `primitive` του `formatSettingValue`, ώστε να
δουλεύει και στο `from`/`to` και στην «Αρχικοποίηση».

## Acceptance

- Test ότι `formatChoice('label', control)` δίνει το ελληνικό του option.
- Test ότι τιμή **εκτός** options επιστρέφεται αυτούσια.
- Test ότι χωρίς `control` (ή με control άλλου τύπου) η τιμή μένει ωμή.
- Test του `HistoryDiff` ότι μια μεταβολή `move → label` αποδίδεται με τα
  δύο ελληνικά, και ότι η «Αρχικοποίηση» δείχνει επίσης ελληνικό.
- Test ότι οι υπόλοιποι τύποι (boolean «ναι/όχι», string-list, τμήματα)
  **δεν** άλλαξαν συμπεριφορά.
- `pnpm test:web` και `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην προσπαθήσεις να δείξεις ονόματα φακέλων/ετικετών αντί για IDs. Θα
  απαιτούσε ζωντανή κλήση στο Zoho ανά προβολή σελίδας — ακριβώς αυτό που
  απαγορεύει το D23. Τα IDs μένουν IDs.
- Μην αλλάξεις τη μορφή του diff ούτε τα badges.
- Μην αγγίξεις το triage explorer ή το dashboard.
