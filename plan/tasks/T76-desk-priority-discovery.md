# T76 — Discovery και επικύρωση των προτεραιοτήτων του Desk

    Status: done
    Phase: 15
    depends_on: T75
    blocks: T79

## Στόχος

Το app μαθαίνει **ζωντανά** ποιες τιμές δέχεται το picklist `priority` του
ενεργού Desk org, τις εκθέτει στο UI ως λίστα επιλογής, και κόβει στο PUT κάθε
`zohoPriority` που δεν ανήκει εκεί.

Αυτό το task **δεν** αγγίζει classification ούτε pipeline — μόνο τον Desk
client, το discovery controller και το validation του PUT.

## Το πρόβλημα που λύνει

Διάβασε **D31** (και το D19 για το «μπλοκάρει μόνο το βέβαιο όχι»). Το T75
δέχεται ελεύθερο κείμενο στο `zohoPriority` επειδή δεν ξέρουμε το picklist του
άλλου org. Ένα τυπογραφικό εκεί δεν χαλάει σήμανση — **απορρίπτει κάθε
`createTicket`** μέχρι να το προσέξει άνθρωπος. Γι' αυτό, σε αντίθεση με τους
στόχους των κανόνων του D28, εδώ επικυρώνουμε ζωντανά.

## Αρχεία

- `apps/api/src/zoho/desk/zoho-desk.client.ts` (νέα `listTicketPriorities`)
- `apps/api/src/zoho/desk/zoho-desk.client.spec.ts`
- `apps/api/src/zoho/desk/dto/` (νέο DTO αν χρειάζεται)
- `apps/api/src/admin/discovery.controller.ts` (νέο endpoint)
- `apps/api/src/admin/discovery.controller.spec.ts`
- `apps/api/src/admin/settings.controller.ts` (επέκταση του validation)
- `apps/api/src/admin/settings.controller.spec.ts`
- `packages/shared/src/` (τύπος της επιλογής, στο μοτίβο του `DeskDepartmentOption`)
- `apps/api/test/settings.e2e-spec.ts`

**Μην αγγίξεις** `apps/api/src/classification/`, `apps/api/src/processing/`,
`apps/web/`.

## Τι να κάνεις

### 0. Το σχήμα, επαληθευμένο ζωντανά

**Δεσμευτικό (D15, και η φιλοσοφία «ρώτα το API, μη διάβασε γι' αυτό»).** Το
σχήμα επαληθεύτηκε ζωντανά στις **2026-07-31** πάνω στο demo org `919565358`,
με `GET {ZOHO_DESK_BASE_URL}/api/v1/organizationFields?module=tickets` και
header `orgId`. Η ωμή απάντηση για το πεδίο:

```json
{
  "allowedValues": [{ "value": "High" }, { "value": "Medium" }, { "value": "Normal" }],
  "displayLabel": "Priority",
  "apiName": "priority",
  "name": "priority",
  "type": "Picklist",
  "isCustomField": false,
  "isMandatory": false,
  "id": "1320663000000000437",
  "maxLength": 120
}
```

**Το κλειδί είναι `value`** — όχι `name`, όχι σκέτο string. Το
`scripts/zoho-discover.mjs:354` γράφει `v.value ?? v.name ?? String(v)`: το
πρώτο σκέλος είναι το σωστό, τα υπόλοιπα περιττά. Γράψε το fixture από **αυτή**
την απάντηση, όχι από την τεκμηρίωση.

Το scope `Desk.settings.READ` **υπάρχει** στο τρέχον token και το endpoint
απαντά κανονικά. Το μονοπάτι αποτυχίας (§3) υλοποιείται παρ' όλα αυτά: αφορά
άλλο org, ανακληθέν scope ή δίκτυο.

### 1. `listTicketPriorities(orgId?)` στον Desk client

Ο client μένει **χαζός HTTP wrapper** — καμία business logic (αρχή διαχωρισμού
ευθυνών, `plan/ARCHITECTURE.md`). Επιστρέφει τις επιτρεπτές τιμές του πεδίου με
`apiName` που ταιριάζει `/^priority$/i`:

- Πεδίο απόν ή χωρίς `allowedValues` → **κενή λίστα**, όχι σφάλμα. Ένα org που
  δεν εκθέτει το picklist δεν είναι σπασμένο· απλώς δεν ξέρουμε.
- Ίδιο μοτίβο σφαλμάτων με τις υπόλοιπες μεθόδους (`ZohoApiError`).

### 2. Discovery endpoint

`GET /admin/discovery/desk/priorities?orgId=`, στο ίδιο ακριβώς μοτίβο με το
`desk/departments` (`discovery.controller.ts:207`) — ίδιο cache, ίδιος
χειρισμός σφαλμάτων. Το `?orgId=` επιτρέπει στο UI να δείχνει τιμές καθώς ο
χρήστης αλλάζει org, πριν σωθεί τίποτα.

### 3. Επικύρωση στο PUT — κάθε γραμμή, μία κλήση

Στο μοτίβο του `checkDepartment()` (`settings.controller.ts:376-398`):

- Νέο `PRIORITY_NOT_IN_ORG` (422) όταν ένα `zohoPriority` δεν ανήκει στο
  picklist του υποψήφιου org.
- **Μία** κλήση `listTicketPriorities` για ολόκληρη τη λίστα, όχι μία ανά γραμμή.
- Το μήνυμα λέει **ποιο `key`** έχει την άκυρη τιμή, και **ποιες τιμές δέχεται**
  το org. Ένα σκέτο «invalid priority» πάνω σε λίστα πέντε γραμμών δεν βοηθά.
- Πολλαπλά άκυρα → ανέφερέ τα **όλα**, όχι μόνο το πρώτο.
- Η επικύρωση τρέχει πάνω στις **προτεινόμενες τιμές συγχωνευμένες με τις
  τρέχουσες** (D18/D19), όπως κάθε άλλος έλεγχος του PUT.
- **D19 χωρίς έκπτωση:** κενή λίστα από τον client (πεδίο απόν, λείπει scope,
  δίκτυο) σημαίνει «δεν ξέρω», όχι «όλα άκυρα». Γράψε `warn` και **άφησε το PUT
  να περάσει**. Μπλοκάρει μόνο το βέβαιο όχι: γνωστό picklist που δεν περιέχει
  την τιμή.

## Acceptance

- Test ότι το `listTicketPriorities` βγάζει τις τιμές από πραγματικό fixture
  (γραμμένο από ζωντανή απάντηση, §0).
- Test ότι πεδίο `priority` απόν → κενή λίστα, όχι throw.
- Test ότι το discovery endpoint επιστρέφει τις τιμές και ότι δεύτερη κλήση
  εξυπηρετείται από cache.
- Test ότι PUT με `zohoPriority` εκτός picklist → 422 `PRIORITY_NOT_IN_ORG`, με
  το `key` **και** τις επιτρεπτές τιμές στο μήνυμα.
- Test ότι PUT με δύο άκυρα entries τα αναφέρει **και τα δύο**.
- Test ότι γίνεται **μία** κλήση ανεξάρτητα από το μήκος της λίστας.
- Test ότι αποτυχία / κενή απάντηση **δεν** μπλοκάρει το PUT, με warn (D19).
- Test ότι PUT με κενή λίστα `zohoDeskPriorities` δεν κάνει καμία κλήση.
- `pnpm test`, `pnpm test:e2e`, `pnpm build`, `pnpm typecheck` πράσινα.

## Μην κάνεις

- Μην βάλεις business logic στον client — φιλτράρισμα και μετάφραση ανήκουν
  στον controller.
- Μην προσθέσεις readiness check ούτε boot-time έλεγχο (D18): ο έλεγχος ζει
  στο PUT, όπου υπάρχει ο άνθρωπος που θα τον διορθώσει.
- Μην κάνεις το κενό picklist λόγο αποτυχίας — «δεν ξέρω» δεν είναι «όχι» (D19).
- Μην αλλάξεις scopes ή env μόνος σου· ανάφερε τι λείπει.
- Μην αγγίξεις το `classification.schema.ts` ή το `act.stage.ts`.
