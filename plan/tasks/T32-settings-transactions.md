# T32 — Ατομική αποθήκευση ρυθμίσεων με transaction

    Status: todo
    Phase: 8
    depends_on: T27
    blocks: —

## Στόχος

Η Mongo τρέχει πλέον ως replica set ενός μέλους, άρα οι multi-document
transactions είναι διαθέσιμες. Το `SettingsRepository.save()` γράφει τη ρύθμιση
και την εγγραφή ιστορικού της **ατομικά**, και όλη η αντιστάθμιση που είχε
χτιστεί για την απουσία τους καταργείται.

## Γιατί

Το T27 υλοποιήθηκε πάνω σε standalone Mongo. Χωρίς transactions, η ατομικότητα
προσεγγίστηκε με σειρά εγγραφών (ιστορικό πρώτα), ανίχνευση ορφανών εγγραφών
και κατώφλι ηλικίας 60''. Λειτουργεί, αλλά:

- Αφήνει ένα πραγματικό ακάλυπτο σενάριο: writer που κρέμεται πάνω από 60''
  ανάμεσα στα δύο γραψίματα.
- Είναι πολύπλοκο για κάτι που η βάση κάνει σωστά από μόνη της.

Με transaction, όλα αυτά γίνονται περιττά. **Η αφαίρεσή τους είναι μέρος του
task, όχι προαιρετική** — αν μείνουν, το repository θα έχει δύο μηχανισμούς
για το ίδιο πράγμα και ο επόμενος αναγνώστης δεν θα ξέρει ποιος ισχύει.

## Αρχεία

- `src/persistence/repositories/settings.repository.ts`
- `src/persistence/repositories/settings.repository.spec.ts`
- `docker-compose.yml`, `.env.example`, `.env` — **έγιναν ήδη**, μην τα αγγίξεις

## Τι να κάνεις

### 1. Το `save()` σε transaction

Άνοιξε session, τύλιξε και τα δύο γραψίματα, commit. Σε αποτυχία, abort — και
τα δύο γυρίζουν πίσω.

Το optimistic locking **παραμένει**: το φίλτρο `{ _id: 'singleton', version:
expectedVersion }` είναι αυτό που κάνει δύο ταυτόχρονους writers να μη χαθούν
σιωπηλά. Η transaction δεν το αντικαθιστά, το συμπληρώνει.

Μέσα σε transaction το conflict μπορεί να εμφανιστεί και ως `TransientTransactionError` /
`WriteConflict` από τη Mongo. Μετάφρασέ το σε `SettingsVersionConflictError` —
ο καλών δεν πρέπει ποτέ να δει ακατέργαστο σφάλμα Mongo. Το acceptance του T27
που το απαιτεί εξακολουθεί να ισχύει.

### 2. Τι φεύγει

- Η σταθερά `ORPHAN_HISTORY_ENTRY_MAX_AGE_MS` και κάθε χρήση της.
- Η `writeHistoryEntry` με τον χειρισμό duplicate key και τη διάκριση
  ορφανού/conflict.
- Το φρέσκο διάβασμα του version για τη διάκριση αυτή.
- Το block comment για την απουσία transactions — αντικαθίσταται από σύντομο
  σχόλιο που λέει τι κάνει η transaction και **γιατί χρειάζεται replica set**
  (ο επόμενος που θα δει standalone Mongo σε άλλο περιβάλλον πρέπει να
  καταλάβει αμέσως γιατί σκάει).

Το unique index στο `version` **μένει** — είναι φθηνό και εξακολουθεί να είναι
σωστό: δύο εγγραφές ιστορικού με το ίδιο version δεν πρέπει να υπάρξουν ποτέ.

### 3. Τα tests

Το `settings.repository.spec.ts` πρέπει να στηθεί με **`MongoMemoryReplSet`**
αντί για `MongoMemoryServer` — οι transactions δεν δουλεύουν σε standalone,
οπότε χωρίς αυτό κάθε test θα σκάει.

```ts
const mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
```

Είναι αισθητά πιο αργό στο στήσιμο. Άλλαξε **μόνο** αυτό το spec — τα υπόλοιπα
repositories δεν χρειάζονται transactions και δεν πρέπει να πληρώσουν το κόστος.

Τα δύο tests που καλύπτουν την ανάκαμψη από ορφανό entry και το κατώφλι
ηλικίας **διαγράφονται** μαζί με τον μηχανισμό που δοκίμαζαν. Στη θέση τους:

- Το `save` γράφει και τα δύο έγγραφα ή **κανένα**: με στημένη αποτυχία στο
  δεύτερο γράψιμο, ούτε το `app_settings` άλλαξε ούτε έμεινε εγγραφή στο
  `settings_history`. Αυτό είναι το test που δικαιολογεί ολόκληρο το task.
- Το conflict εξακολουθεί να είναι `SettingsVersionConflictError`, ποτέ
  ακατέργαστο σφάλμα Mongo.

Όλα τα υπόλοιπα acceptance criteria του T27 (merge όχι replace, κανένα entry
χωρίς πραγματική αλλαγή, `expectedVersion: 0` σε κενή βάση) παραμένουν και
πρέπει να συνεχίσουν να περνούν **αυτούσια**.

## Acceptance

- Το test «όλα ή τίποτα» με στημένη αποτυχία στο δεύτερο γράψιμο.
- Κάθε υπάρχον test του T27 που δεν αφορά ορφανά entries περνά χωρίς αλλαγή
  στο τι ελέγχει.
- Καμία αναφορά σε `ORPHAN_HISTORY_ENTRY_MAX_AGE_MS` δεν έχει μείνει στο repo.
- `pnpm test`, `pnpm test:e2e`, `pnpm lint`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην αλλάξεις τα υπόλοιπα repository specs σε `MongoMemoryReplSet`.
- Μην αφαιρέσεις το optimistic locking — η transaction δεν το αντικαθιστά.
- Μην αφήσεις τον παλιό μηχανισμό «για κάθε ενδεχόμενο».
- Μην αγγίξεις `docker-compose.yml` / `.env*` — έγιναν ήδη.
