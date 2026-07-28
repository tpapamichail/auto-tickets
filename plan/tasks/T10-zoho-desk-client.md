# T10 — Zoho Desk client

    Status: done
    Phase: 2
    depends_on: T08
    blocks: T21

## Στόχος

Χαζός HTTP wrapper πάνω από το Zoho Desk API. **Καμία business logic.**

## Αρχεία

- `src/zoho/desk/zoho-desk.client.ts`
- `src/zoho/desk/dto/*.ts`
- `src/zoho/desk/zoho-desk.client.spec.ts`
- `test/fixtures/zoho-desk/*.json`

## Τι να κάνεις

```ts
findContactByEmail(email: string): Promise<DeskContact | null>
createContact(input: CreateContactInput): Promise<DeskContact>
createTicket(input: CreateTicketInput): Promise<DeskTicket>
addComment(ticketId: string, body: string): Promise<void>
```

Endpoints (base: `ZOHO_DESK_BASE_URL`):
- `GET /api/v1/contacts/search?email=…`
- `POST /api/v1/contacts`
- `POST /api/v1/tickets`
- `POST /api/v1/tickets/{id}/comments`

**Headers σε ΚΑΘΕ κλήση:**
```
Authorization: Zoho-oauthtoken {token}   ← getAccessToken('DESK')
orgId: {ZOHO_DESK_ORG_ID}
```
> Χωρίς το `orgId` το Desk επιστρέφει 401 που μοιάζει με πρόβλημα token.
> Αν λείπει από το config, σκάσε στο boot με σαφές μήνυμα.

`CreateTicketInput` περιλαμβάνει `departmentId`, `contactId`, `subject`,
`description`, `priority`, `tags: string[]`.

> **Δεν υπάρχει πεδίο `category`** στο ticket — δες `DECISIONS.md` D4.
> Η κατηγορία περνά ως tag. Μη στείλεις `category` στο payload.

Ίδια HTTP συμπεριφορά με το T09 (401 / 429 / 5xx / backoff+jitter / 5
προσπάθειες / `ZohoApiError`). Χρησιμοποίησε το ίδιο shared helper.
Σε 401: `authService.invalidate('DESK')` — **όχι** `'MAIL'`.

## Acceptance

- Tests με nock και fixtures.
- Test ότι το header `orgId` υπάρχει σε **κάθε** request.
- Test ότι `findContactByEmail` επιστρέφει `null` (όχι exception) όταν το
  search γυρίζει κενό.
- Test 429 backoff και 401 invalidate+retry.
- Test ότι το payload του `createTicket` **δεν** περιέχει `category`.

## Μην κάνεις

- Καμία λογική «βρες ή δημιούργησε contact» εδώ — ανήκει στο act stage (T21).
- Κανένας έλεγχος `SHADOW_MODE`.
- Καμία sanitization του input — γίνεται πριν, στο T19/T21.
