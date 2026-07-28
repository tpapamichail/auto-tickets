# T30 — Ένα snapshot ρυθμίσεων ανά job

    Status: done
    Phase: 8
    depends_on: T28
    blocks: —

## Στόχος

Κάθε job επεξεργάζεται ένα μήνυμα με **μία** συνεπή εικόνα των ρυθμίσεων
(D17). Το `settingsVersion` γράφεται στο audit ώστε κάθε απόφαση να είναι
αναπαραγώγιμη.

## Το πρόβλημα που λύνει

Μέχρι το T28 το config ήταν σταθερό για όλη τη ζωή της διεργασίας. Τώρα
αλλάζει runtime, και τα stages τρέχουν σε βάθος χρόνου — ένα job που περιμένει
απάντηση από το LLM μπορεί να κρατήσει δευτερόλεπτα. Χωρίς μέτρο, ένα μήνυμα
περνά το `llm` stage με το παλιό threshold και το `act` stage με το νέο: μια
ταξινόμηση που δεν αντιστοιχεί σε **καμία** ρύθμιση που υπήρξε ποτέ, και που
κανένα audit δεν μπορεί να εξηγήσει.

## Αρχεία

- `src/processing/pipeline.types.ts` (πεδίο `settings` στο `PipelineContext`)
- `src/processing/triage.pipeline.ts` (λήψη snapshot)
- `src/processing/stages/*.stage.ts` (ανάγνωση από το context)
- `src/persistence/schemas/classification-audit.schema.ts` (`settingsVersion`)
- `src/classification/llm/classifier.service.ts` (προώθηση του version)
- τα αντίστοιχα `*.spec.ts`

## Τι να κάνεις

### 1. Το snapshot μπαίνει στο context

```ts
export interface PipelineContext {
  zohoMessageId: string;
  summary: MailMessageSummary;
  /**
   * Οι ρυθμίσεις όπως ίσχυαν όταν ξεκίνησε αυτό το job. **Δεν** είναι
   * προαιρετικό: ένα job χωρίς ρυθμίσεις δεν μπορεί να ξεκινήσει.
   */
  readonly settings: SettingsSnapshot;
  // ... τα υπόλοιπα αμετάβλητα
}
```

Είναι το **μόνο** υποχρεωτικό πεδίο εκτός των `zohoMessageId`/`summary`.
Δηλώνεται `readonly` και το αντικείμενο είναι ήδη immutable από το T28 — τα
stages δεν μπορούν να το πειράξουν.

### 2. Η pipeline παίρνει το snapshot **μία φορά**

Στην αρχή του `TriagePipeline.run()`, πριν το `fetchContent`:
`const settings = await this.settingsService.snapshot()`.

Καμία άλλη κλήση `snapshot()` μέσα στη ροή ενός job.

### 3. Τα stages διαβάζουν **μόνο** από το context

Αφαίρεσε κάθε injection του `SettingsService` από τα stages. Το
`act.stage.ts` παίρνει το `shadowMode`, τα folder IDs και το department από το
`ctx.settings`· το `llm.stage.ts` τα thresholds· το `normalize.stage.ts` το
`maxContentChars`.

**Το `shadowMode` έχει προτεραιότητα στον έλεγχο.** Είναι η ρύθμιση που
καθορίζει αν γράφουμε στο Desk· αν αλλάξει στη μέση ενός job, το μήνυμα πρέπει
να ακολουθήσει την τιμή που ίσχυε όταν ξεκίνησε, όχι αυτήν που ίσχυε όταν
έφτασε στο `act`. Το `ARCHITECTURE.md` ορίζει το `act` ως το **μοναδικό**
σημείο ελέγχου του `SHADOW_MODE` — αυτό δεν αλλάζει, αλλάζει μόνο η πηγή της
τιμής.

### 4. `settingsVersion` στο audit

Πρόσθεσε `settingsVersion: number` στο `classification-audit.schema.ts`,
δίπλα στο υπάρχον `promptVersion`. Ίδιο σκεπτικό, ίδια θέση: το `promptVersion`
απαντά «με ποιο prompt κρίθηκε», το `settingsVersion` απαντά «με ποια
κατώφλια».

Ο `ClassifierService` το παίρνει από το snapshot που ήδη ταξιδεύει στο context.

Για υπάρχουσες εγγραφές χωρίς το πεδίο, βάλε default `0` — σημαίνει «πριν
υπάρξουν εκδόσεις ρυθμίσεων». Μη γράψεις migration.

### 5. Οι υπηρεσίες εκτός pipeline δεν αλλάζουν

`PollerService`, `ClaimReaperService`, `WatermarkStore`, `RuleEngineService`
και οι Zoho clients **δεν** παίρνουν snapshot ανά job — δεν τρέχουν μέσα σε
job. Συνεχίζουν να διαβάζουν από τον `SettingsService` όπως τους άφησε το T28.

Ο `RuleEngineService` είναι το οριακό σημείο: καλείται *από* stage. Πέρασέ του
τα `blockedDomains`/`dropSenders` **ως παραμέτρους** από το `ctx.settings`,
ώστε να μη διαβάζει δικές του τιμές μέσα σε job — και να παραμείνει pure, όπως
το ορίζει το `ARCHITECTURE.md`.

## Acceptance

- Test ότι το `run()` καλεί `snapshot()` **ακριβώς μία φορά** ανά job.
- Test ότι αλλαγή ρύθμισης **στη μέση** ενός job δεν επηρεάζει το job σε
  εξέλιξη: με stubbed service που αλλάζει τιμή ανάμεσα σε δύο stages, η απόφαση
  ακολουθεί την αρχική τιμή.
- Test ειδικά για το `shadowMode`: αλλαγή σε `false` μετά την εκκίνηση δεν
  προκαλεί γράψιμο στο Desk για το τρέχον job.
- Test ότι το `classification_audit` γράφει το `settingsVersion` του snapshot.
- Test ότι κανένα stage δεν κάνει inject τον `SettingsService` (grep-style
  assertion ή έλεγχος του constructor — αρκεί να είναι ρητό).
- `pnpm test`, `pnpm test:e2e`, `pnpm build` πράσινα.

## Μην κάνεις

- Μην καλέσεις `snapshot()` μέσα σε stage.
- Μην κάνεις το `settings` προαιρετικό στο `PipelineContext`.
- Μη γράψεις migration για το `settingsVersion` — default `0` αρκεί.
- Μην αλλάξεις το ποιο stage ελέγχει το `shadowMode`.
