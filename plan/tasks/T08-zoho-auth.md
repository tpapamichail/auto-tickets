# T08 — Zoho auth service

    Status: done
    Phase: 2
    depends_on: T02, T06, T07
    blocks: T09, T10

## Στόχος

Token manager με **ανεξάρτητο state ανά service** (δες `DECISIONS.md` D2):
ένα `client_id`/`client_secret`, δύο refresh tokens, δύο access tokens.
In-memory cache με Mongo fallback και mutex ανά service.

## Αρχεία

- `src/zoho/auth/zoho-auth.service.ts`
- `src/zoho/auth/zoho-auth.service.spec.ts`
- `src/zoho/zoho.module.ts`

## Τι να κάνεις

```ts
type ZohoService = 'MAIL' | 'DESK';

getAccessToken(service: ZohoService): Promise<string>
invalidate(service: ZohoService): Promise<void>
```

Το state κρατείται **keyed ανά service** — π.χ.
`private state: Record<ZohoService, { cached: CachedToken | null; refreshPromise: Promise<string> | null }>`.
Μην κρατήσεις ένα κοινό `refreshPromise`: ένα refresh του Mail δεν πρέπει να
μπλοκάρει το Desk.

Λογική του `getAccessToken(service)`:
1. In-memory cache του **συγκεκριμένου** service έγκυρο (λήγει σε >5') →
   επίστρεψέ το.
2. Αλλιώς `OAuthTokenRepository.get(service)` → αποκρυπτογράφησε → αν έγκυρο,
   γέμισε το cache και επίστρεψε.
3. Αλλιώς **refresh**: `POST {ZOHO_ACCOUNTS_BASE_URL}/oauth/v2/token` με
   `grant_type=refresh_token`, `client_id`, `client_secret`, και το
   **refresh token του service**:
   - `MAIL` → `ZOHO_MAIL_REFRESH_TOKEN`
   - `DESK` → `ZOHO_DESK_REFRESH_TOKEN`
4. Κρυπτογράφησε, `save(service, …)`, γέμισε cache.

**Mutex ανά service:** ταυτόχρονοι καλούντες του ίδιου service περιμένουν το
ίδιο promise. Καλούντες διαφορετικών services προχωρούν παράλληλα.

**Προληπτικό refresh:** access token 1 ώρα → ανανέωση στα **55'** (θεώρησέ το
ληγμένο 5' νωρίτερα).

`invalidate(service)` καθαρίζει cache **και** Mongo **μόνο** για αυτό το
service. Καλείται σε 401 από τον αντίστοιχο client.

## Acceptance

- Test: 10 ταυτόχρονες `getAccessToken('MAIL')` σε άδειο cache → **ακριβώς
  ένα** refresh request.
- Test: ταυτόχρονες `getAccessToken('MAIL')` και `getAccessToken('DESK')` →
  **δύο** refresh requests, το ένα δεν περιμένει το άλλο.
- Test: κάθε service στέλνει το **δικό του** refresh token στο POST body.
- Test: token που λήγει σε 3' προκαλεί refresh, σε 30' όχι.
- Test: άδειο cache αλλά έγκυρο Mongo → **κανένα** HTTP call.
- Test: `invalidate('MAIL')` **δεν** αγγίζει το cache/Mongo του DESK.
- Test: refresh failure ξαναπετιέται και **δεν** αφήνει το mutex κλειδωμένο
  (επόμενη κλήση ξαναπροσπαθεί).

## Μην κάνεις

- Μην αποθηκεύσεις τα **refresh** tokens στη Mongo — μένουν σε env (D2).
- Μην κρατήσεις κοινό cache ή κοινό mutex για τα δύο services.
- Μη λογγάρεις κανένα token, ούτε μερικώς.
- Μη βάλεις εδώ retry/backoff για 429 — ανήκει στους clients (T09/T10).
