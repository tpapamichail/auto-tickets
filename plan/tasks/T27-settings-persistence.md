# T27 — Mongo: `app_settings` + `settings_history`

    Status: done
    Phase: 8
    depends_on: T26
    blocks: T28

## Στόχος

Αποθήκευση των λειτουργικών ρυθμίσεων με **optimistic locking** και πλήρες
ιστορικό αλλαγών (D17).

## Αρχεία

- `src/persistence/schemas/app-settings.schema.ts` **(νέο)**
- `src/persistence/schemas/settings-history.schema.ts` **(νέο)**
- `src/persistence/repositories/settings.repository.ts` **(νέο)**
- `src/persistence/repositories/settings.repository.spec.ts` **(νέο)**
- `src/persistence/persistence.module.ts` (δήλωση των νέων)

## Τι να κάνεις

### 1. `app_settings` — singleton document

```ts
{
  _id: 'singleton',        // literal, σταθερό — D17: single-tenant
  values: Record<string, unknown>,   // partial, μόνο ό,τι έχει οριστεί ρητά
  version: number,         // ξεκινά στο 1, +1 σε κάθε εγγραφή
  updatedAt: Date,
  updatedBy: string,
}
```

Δύο σημεία που δεν είναι προφανή:

**Το `values` είναι partial.** Αποθηκεύονται **μόνο** οι ρυθμίσεις που έχουν
οριστεί ρητά. Ό,τι λείπει το καλύπτει η αλυσίδα env → default του T28. Αν
γράφαμε ολόκληρο το αντικείμενο με τα defaults μέσα, μια μελλοντική αλλαγή
default δεν θα έφτανε ποτέ σε καμία υπάρχουσα εγκατάσταση — θα ήταν
«παγωμένη» πίσω από τιμές που κανείς δεν επέλεξε.

**Το `_id` είναι σταθερό literal.** Έτσι το `findOneAndUpdate` με `upsert`
είναι ατομικό και δεν μπορούν να υπάρξουν ποτέ δύο έγγραφα ρυθμίσεων.

### 2. `settings_history` — μία εγγραφή ανά αλλαγή

```ts
{
  version: number,         // η νέα έκδοση, unique index
  changes: Array<{ key: string; from: unknown; to: unknown }>,
  changedAt: Date,
  changedBy: string,
}
```

Μόνο τα πεδία **που όντως άλλαξαν** — όχι ολόκληρο snapshot. Αν το `to`
ισούται με το `from`, το πεδίο δεν μπαίνει καθόλου στο `changes`· και αν το
`changes` βγει κενό, **καμία** εγγραφή δεν γράφεται και το `version` **δεν**
αυξάνεται. Ένα PUT που δεν αλλάζει τίποτα δεν είναι γεγονός.

### 3. Το repository

```ts
load(): Promise<StoredSettings | null>
save(input: {
  values: Record<string, unknown>;   // partial — merge, όχι replace
  expectedVersion: number;
  changedBy: string;
}): Promise<StoredSettings>
history(limit: number): Promise<SettingsHistoryEntry[]>
```

**Optimistic locking:** το `save` κάνει `findOneAndUpdate` με φίλτρο
`{ _id: 'singleton', version: expectedVersion }`. Αν δεν βρει έγγραφο, πετά
`SettingsVersionConflictError` (πρόσθεσέ το στο
`common/errors/domain-errors.ts`). Χωρίς αυτό, δύο ταυτόχρονα PUT από δύο
καρτέλες του UI θα έχαναν σιωπηλά το ένα από τα δύο σετ αλλαγών.

Ειδική περίπτωση που **πρέπει** να καλύψεις: όταν δεν υπάρχει καθόλου έγγραφο,
το `expectedVersion: 0` επιτρέπει το πρώτο upsert. Οποιοδήποτε άλλο
`expectedVersion` σε κενή βάση είναι conflict.

**Ατομικότητα ιστορικού.** Οι transactions απαιτούν replica set· το
`docker-compose.yml` σηκώνει standalone `mongo:8`, άρα δεν υπάρχουν — ούτε σε
παραγωγή ούτε στο `mongodb-memory-server` των tests.

Η σειρά είναι λοιπόν: **πρώτα** το `settings_history` με το νέο version,
**μετά** το `app_settings` με το optimistic lock. Η αντίστροφη σειρά θα άφηνε
αλλαγή ρύθμισης χωρίς καμία εξήγηση στο ιστορικό — ακριβώς αυτό που το D17
υπάρχει για να αποτρέψει.

**Και η ανάκαμψη είναι μέρος της απαίτησης.** Αν το δεύτερο γράψιμο αποτύχει,
μένει ορφανό history entry. Χωρίς πρόβλεψη, η επόμενη απόπειρα χτυπά το unique
index και **κάθε** μελλοντική αλλαγή ρυθμίσεων αποτυγχάνει μόνιμα — μια
στιγμιαία αποτυχία δικτύου κλειδώνει το σύστημα.

Στο duplicate key, ξεχώρισε τις δύο περιπτώσεις με το `version` που ήδη έχεις
διαβάσει:

| Συνθήκη | Σημασία | Ενέργεια |
|---|---|---|
| `existing.version > currentVersion` | έκδοση που δεν εφαρμόστηκε ποτέ | αντικατάσταση, συνέχεια |
| αλλιώς | κάποιος πρόλαβε | `SettingsVersionConflictError` |

Έτσι το ορφανό entry δεν είναι απλώς αβλαβές, είναι **αυτο-ιώμενο** — και αυτό
είναι που κάνει τη σειρά history-πρώτα ασφαλή.

### 4. Indexes

- `app_settings`: το `_id` αρκεί.
- `settings_history`: unique στο `version`, φθίνον index στο `changedAt`.

## Acceptance

- Integration test με την υπάρχουσα υποδομή του `persistence.integration.spec.ts`:
  - πρώτο `save` σε κενή βάση με `expectedVersion: 0` → δημιουργεί με `version: 1`
  - δεύτερο `save` με ξεπερασμένο `expectedVersion` → `SettingsVersionConflictError`
  - το `save` κάνει **merge**, δεν αντικαθιστά: ρύθμιση που δεν στάλθηκε επιβιώνει
  - το `settings_history` παίρνει μόνο τα αλλαγμένα πεδία, με σωστά `from`/`to`
  - `save` χωρίς καμία πραγματική αλλαγή → το `version` μένει ίδιο, κανένα
    history entry
  - **ανάκαμψη**: με προϋπάρχον ορφανό history entry (`currentVersion + 1`), το
    `save` πετυχαίνει, το entry αντικαθίσταται, κανένα διπλότυπο
  - πραγματικό conflict δεν καταπίνεται ως «ορφανό»
  - καμία διαρροή `MongoServerError` προς τον καλούντα — μόνο σφάλματα domain
- `pnpm test` πράσινο, `pnpm build` καθαρό.

## Μην κάνεις

- Μην αποθηκεύσεις ποτέ secrets εδώ — δεν είναι στη βάση εξ ορισμού (D17).
- Μη βάλεις καμία default τιμή στο σχήμα της Mongo· τα defaults ζουν **μόνο**
  στο `settings.schema.ts` (T26).
- Μη γράψεις caching ή env fallback — είναι T28.
