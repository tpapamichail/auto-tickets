# T07 — Token cipher (AES-256-GCM)

    Status: todo
    Phase: 2
    depends_on: T02
    blocks: T08

## Στόχος

Κρυπτογράφηση του access token at rest. Το κλειδί έρχεται από
`TOKEN_ENCRYPTION_KEY` (64 hex chars = 32 bytes).

## Αρχεία

- `src/common/crypto/token-cipher.ts`
- `src/common/crypto/token-cipher.spec.ts`

## Τι να κάνεις

```ts
encrypt(plaintext: string): string   // "v1:<iv_b64>:<tag_b64>:<ciphertext_b64>"
decrypt(payload: string): string
```

- Αλγόριθμος: `aes-256-gcm` από το `node:crypto`.
- **Τυχαίο IV 12 bytes ανά κλήση** — ποτέ σταθερό.
- Auth tag 16 bytes, αποθηκευμένο στο payload.
- Πρόθεμα έκδοσης `v1:` ώστε να είναι δυνατή μελλοντική rotation.
- Σε αποτυχία αποκρυπτογράφησης (λάθος κλειδί, αλλοιωμένο payload) πέτα
  τυποποιημένο `TokenDecryptionError` — **ποτέ** μην επιστρέψεις μερικό ή
  σκουπίδι αποτέλεσμα.

## Acceptance

- Round-trip test: `decrypt(encrypt(x)) === x`.
- Δύο κλήσεις `encrypt` με **ίδιο** input δίνουν **διαφορετικό** ciphertext
  (αποδεικνύει τυχαίο IV).
- Αλλοίωση ενός byte του ciphertext ή του tag → `TokenDecryptionError`.
- Αποκρυπτογράφηση με διαφορετικό κλειδί → `TokenDecryptionError`.
- Test με κλειδί λάθους μήκους → σφάλμα στο construction.

## Μην κάνεις

- Μη χρησιμοποιήσεις `aes-256-cbc` ή οτιδήποτε χωρίς authentication.
- Μη λογγάρεις ποτέ το plaintext token ή το κλειδί.
- Μην αποθηκεύσεις το κλειδί πουθενά — μόνο από config.
