# T49 — Ετικέτες Zoho Mail: client και discovery

    Status: todo
    Phase: 11
    depends_on: —
    blocks: T51, T52

## Στόχος

Ο `ZohoMailClient` μαθαίνει **ετικέτες**: να τις διαβάζει (για τη λίστα
επιλογής του UI) και να τις εφαρμόζει σε μήνυμα. Νέο discovery endpoint
`GET /admin/discovery/mail/labels`, στο μοτίβο του υπάρχοντος
`mail/folders`.

Αυτό το task **δεν** αγγίζει ρυθμίσεις, pipeline ή UI — μόνο τον client, τα
wire DTOs, το discovery και το `packages/shared`.

## Τα σχήματα του API — επιβεβαιωμένα ζωντανά, μη τα «διορθώσεις»

Επαληθεύτηκαν με πραγματικές κλήσεις στις 2026-07-29 (D24). Το D15 υπάρχει
ακριβώς επειδή fixtures γραμμένα από την τεκμηρίωση επιβίωσαν σε 790 πράσινα
tests ενώ ήταν λάθος:

- `PUT /api/accounts/{accountId}/updatemessage` δέχεται `mode: "applyLabel"`
  (και `"removeLabel"`, που **δεν** χρειαζόμαστε εδώ).
- **Το `labelId` είναι array of strings**: `{ mode, messageId: [id],
  labelId: ["<labelId>"] }`. Σκέτο string ή αριθμός απαντά `404
  JSON_PARSE_ERROR` — σφάλμα που δεν λέει τίποτα για τον τύπο, οπότε αν το
  γράψεις λάθος θα ψάχνεις αλλού.
- Το υπάρχον scope `ZohoMail.messages.UPDATE` **αρκεί** για το apply.
- `GET /api/accounts/{accountId}/labels` **υπάρχει ως route** αλλά το
  σημερινό refresh token δεν έχει το scope: απαντά `401` με σώμα
  `[2, {"errorCode":"INVALID_OAUTHSCOPE", ...}]`. Αυτό είναι **αναμενόμενη
  κατάσταση παραγωγής** μέχρι να ανανεωθεί το token, όχι bug προς παράκαμψη.
- Το `updatemessage` **δεν επικυρώνει το messageId** — ανύπαρκτο id απαντά
  `200 success`. Μη γράψεις test ή σχόλιο που υπονοεί ότι το `200`
  αποδεικνύει πως κάτι άλλαξε.

Το σχήμα της απάντησης του `/labels` **δεν** έχει επιβεβαιωθεί (δεν το
επιτρέπει το scope). Γράψε τον mapper αμυντικά και **βάλε ρητό σχόλιο** στο
wire DTO ότι είναι το μόνο σχήμα του αρχείου χωρίς ζωντανό snapshot.

## Αρχεία

- `apps/api/src/zoho/mail/dto/zoho-mail-wire.dto.ts` (νέο `ZohoMailLabelWire`)
- `apps/api/src/zoho/mail/dto/mail-label.dto.ts` (νέο)
- `apps/api/src/zoho/mail/zoho-mail.client.ts`
- `apps/api/src/zoho/mail/zoho-mail.client.spec.ts`
- `apps/api/src/admin/discovery.controller.ts`
- `apps/api/src/admin/discovery.controller.spec.ts`
- `packages/shared/src/admin.ts` (νέο `MailLabelOption`)

**Μην αγγίξεις** `settings.schema.ts`, `readiness.service.ts`,
`settings.controller.ts`, οτιδήποτε κάτω από `src/processing/`, ή το
`apps/web` — είναι δουλειά των T50/T51/T52.

## Τι να κάνεις

### 1. Wire DTO και δημόσιο DTO

Στο `zoho-mail-wire.dto.ts`, στο μοτίβο του `ZohoMailFolderWire`:

```ts
/**
 * ΠΡΟΣΟΧΗ: το μόνο wire σχήμα αυτού του αρχείου **χωρίς** ζωντανό snapshot —
 * το scope για `GET /labels` λείπει από το σημερινό token (D24). Τα ονόματα
 * πεδίων είναι εικασία από την τεκμηρίωση· ο mapper τα διαβάζει αμυντικά.
 */
export interface ZohoMailLabelWire {
  readonly labelId: string;
  readonly labelName?: string;
  readonly color?: string;
}
```

Δημόσιο `MailLabel { labelId, name, color }` σε `dto/mail-label.dto.ts`, στο
μοτίβο του `MailFolder`.

### 2. `listLabels(accountId?)`

Ακριβώς το μοτίβο του `listFolders` (`zoho-mail.client.ts:266-275`):
προαιρετικό `accountId` ώστε το UI να δείχνει ετικέτες λογαριασμού που ο
χρήστης μόλις διάλεξε και δεν σώθηκε ακόμη.

Ο mapper κρατά **ποτέ κενό όνομα**: όταν λείπει το `labelName`, πέσε στο
`labelId` — μια ετικέτα χωρίς ετικέτα δεν επιλέγεται από λίστα (ίδιο
σκεπτικό με το `toMailAccount`).

### 3. `applyLabel(messageId, labelId)`

Στο μοτίβο των `moveToFolder`/`markAsRead`, με **σταθερά** `APPLY_LABEL_MODE`
δίπλα στις υπάρχουσες. Το `labelId` μπαίνει **σε array** — γράψε σχόλιο μιας
γραμμής ότι σκέτο string δίνει `JSON_PARSE_ERROR`, αλλιώς κάποιος θα το
«απλοποιήσει».

Ο client μένει **χαζός**: καμία απόφαση για το πότε μπαίνει ετικέτα, κανένας
έλεγχος shadow mode, καμία γνώση των ρυθμίσεων. Αυτά ανήκουν στο T51.

### 4. Discovery endpoint

`MailLabelOption { id, name }` στο `packages/shared/src/admin.ts`, δίπλα στο
`MailFolderOption` — **χωρίς** `path`: οι ετικέτες δεν έχουν ιεραρχία.
Εξάγεται ήδη αυτόματα από το `index.ts`.

Στον `DiscoveryController`, στο μοτίβο του `folders()`:

```ts
@Get('mail/labels')
async labels(@Query('accountId') accountId?: string): Promise<MailLabelOption[]>
```

με cache key `mail/labels:${accountId ?? ''}`. Πρόσθεσε το re-export του
τύπου στο υπάρχον `export type {...}` block.

**Καμία ειδική μεταχείριση του 401.** Ο `attempt()` το κάνει ήδη `502` με
σαφή αιτία, και ο κανόνας 1 του controller λέει «ποτέ κενή λίστα σε
αποτυχία» — κενή λίστα εδώ θα σήμαινε «ο λογαριασμός δεν έχει ετικέτες» και
θα έστελνε τον χρήστη να ψάχνει λάθος πράγμα, ενώ το πραγματικό πρόβλημα
είναι scope που λείπει.

## Acceptance

- Test ότι το `listLabels` καλεί `GET /api/accounts/{id}/labels` και
  μεταφράζει τη λίστα σε `MailLabel[]`.
- Test ότι το `listLabels(accountId)` με ρητό όρισμα χτυπά **εκείνον** τον
  λογαριασμό, όχι αυτόν των ρυθμίσεων (μοτίβο `listFolders`, γραμμή 513).
- Test ότι ετικέτα **χωρίς** `labelName` παίρνει το `labelId` ως όνομα.
- Test ότι κενό `data` δίνει `[]` χωρίς exception.
- Test ότι το `applyLabel` στέλνει `PUT /updatemessage` με **ακριβώς**
  `{ mode: 'applyLabel', messageId: [id], labelId: [labelId] }` — το test
  πρέπει να αποτυγχάνει αν κάποιος βγάλει το array από το `labelId`.
- Test ότι σφάλμα του Zoho στο `applyLabel` **προωθείται** (ο client δεν
  καταπίνει τίποτα — ο χειρισμός ανήκει στο act stage).
- Test του endpoint: επιστρέφει `{id, name}` και χρησιμοποιεί το cache.
- Test ότι αποτυχία του `listLabels` γίνεται `502`, **όχι** κενή λίστα.
- `pnpm test` και `pnpm build` πράσινα.

## Μην κάνεις

- **Μην** στείλεις το `labelId` ως σκέτο string «γιατί έτσι κάνει το
  `moveToFolder` με το `destfolderId`». Είναι διαφορετικό πεδίο του ίδιου
  endpoint με διαφορετικό τύπο — επιβεβαιωμένο ζωντανά.
- Μην υλοποιήσεις `removeLabel`, `createLabel` ή διαγραφή. Το app δεν
  δημιουργεί ποτέ φακέλους (D15) και για τον ίδιο λόγο δεν δημιουργεί
  ετικέτες.
- Μην προσθέσεις `verifyLabels` ή οποιονδήποτε readiness έλεγχο — T50.
- Μην βάλεις retry/backoff: τα δίνει ο `ZohoHttpClient`.
- Μην «φτιάξεις» fixture που δείχνει επιτυχή απάντηση του `/labels` σαν να
  την είδαμε. Το σχόλιο ότι είναι ανεπιβεβαίωτο σχήμα μένει.
