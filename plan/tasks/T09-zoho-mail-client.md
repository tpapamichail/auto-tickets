# T09 — Zoho Mail client

    Status: done
    Phase: 2
    depends_on: T08
    blocks: T13, T21

## Στόχος

Χαζός HTTP wrapper πάνω από το Zoho Mail API. **Καμία business logic.**

## Αρχεία

- `src/zoho/mail/zoho-mail.client.ts`
- `src/zoho/mail/dto/*.ts`
- `src/zoho/mail/zoho-mail.client.spec.ts`
- `test/fixtures/zoho-mail/*.json`

## Τι να κάνεις

```ts
listMessages(p: { folderId: string; start: number; limit: number }): Promise<MailMessageSummary[]>
getContent(messageId: string): Promise<string>
getOriginalMessage(messageId: string): Promise<string>   // raw RFC822
moveToFolder(messageId: string, folderId: string): Promise<void>
listFolders(): Promise<MailFolder[]>
```

Endpoints (base: `ZOHO_MAIL_BASE_URL`, account: `ZOHO_MAIL_ACCOUNT_ID`):
- `GET /api/accounts/{accountId}/messages/view?folderId=…&start=…&limit=…`
- `GET /api/accounts/{accountId}/folders`
- `GET /api/accounts/{accountId}/messages/{messageId}/content`
- `GET /api/accounts/{accountId}/messages/{messageId}/originalmessage`
- `PUT /api/accounts/{accountId}/updatemessage` (move — mode `moveMessage`)

Header: `Authorization: Zoho-oauthtoken {token}` από
`ZohoAuthService.getAccessToken('MAIL')`.

**Κοινή HTTP συμπεριφορά** (μοιράζεται με το T10 — βάλ' την σε base class ή
shared helper στο `common/utils/backoff.ts`):
- **401** → `authService.invalidate('MAIL')`, retry **μία** φορά.
- **429** → exponential backoff **με jitter**, μέχρι 5 προσπάθειες.
- **5xx** → ίδιο backoff.
- Μετά την εξάντληση → τυποποιημένο `ZohoApiError` με status και endpoint.

**`getOriginalMessage`** επιστρέφει raw RFC822· το parsing των headers
**δεν** γίνεται εδώ — γίνεται στο rule engine (T16). Ο client μένει χαζός.

## Acceptance

- Tests με **nock** και fixtures από πραγματικά σχήματα απαντήσεων.
- Test 429 → backoff → επιτυχία στη 3η προσπάθεια.
- Test 401 → invalidate → ένα retry → επιτυχία.
- Test ότι μετά από 5 × 429 πετά `ZohoApiError`.
- Test ότι το `listMessages` σέβεται `start`/`limit` στα query params.

## Μην κάνεις

- Καμία λογική watermark/paging εδώ — ανήκει στον poller (T13).
- Κανένας έλεγχος `SHADOW_MODE` εδώ — ο guard είναι μόνο στο act stage (T21).
- Μη parse-άρεις headers ή HTML εδώ.
