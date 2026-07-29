import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // GCM standard — ούτε λιγότερο ούτε περισσότερο.
const AUTH_TAG_BYTES = 16;
const PAYLOAD_VERSION = 'v1';
const PAYLOAD_SEGMENTS = 4;
const KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Ενιαίο μήνυμα για **κάθε** αποτυχία αποκρυπτογράφησης: λάθος κλειδί,
 * αλλοιωμένο tag, άγνωστη έκδοση ή κακοσχηματισμένο payload δίνουν ακριβώς
 * το ίδιο σφάλμα. Ο καλών δεν μαθαίνει *γιατί* απέτυχε — και ποτέ δεν
 * μπαίνει στο μήνυμα το payload, το ciphertext ή το κλειδί.
 */
const DECRYPTION_FAILED_MESSAGE = 'Αποτυχία αποκρυπτογράφησης token.';

/** Σφάλμα διαμόρφωσης: το `TOKEN_ENCRYPTION_KEY` δεν είναι έγκυρο κλειδί. */
export class InvalidEncryptionKeyError extends Error {
  constructor() {
    super(
      'Το TOKEN_ENCRYPTION_KEY πρέπει να είναι hex string ακριβώς 64 ' +
        'χαρακτήρων (32 bytes) — π.χ. από `openssl rand -hex 32`.',
    );
    this.name = 'InvalidEncryptionKeyError';
  }
}

/** Τυποποιημένο σφάλμα αποκρυπτογράφησης — χωρίς λεπτομέρειες αιτίας. */
export class TokenDecryptionError extends Error {
  constructor() {
    super(DECRYPTION_FAILED_MESSAGE);
    this.name = 'TokenDecryptionError';
  }
}

/**
 * Αυστηρό base64 decode. Το `Buffer.from(x, 'base64')` του Node αγνοεί
 * σιωπηλά άκυρους χαρακτήρες, οπότε ελέγχουμε ότι το re-encode δίνει
 * πίσω *ακριβώς* το input (canonical, σωστό padding). Επιστρέφει `null`
 * αντί να πετάξει, ώστε ο καλών να δώσει το ενιαίο σφάλμα.
 */
function decodeStrictBase64(value: string): Buffer | null {
  const decoded = Buffer.from(value, 'base64');
  return decoded.toString('base64') === value ? decoded : null;
}

/**
 * Κρυπτογράφηση access token at rest με AES-256-GCM (authenticated
 * encryption — αλλοίωση του ciphertext ανιχνεύεται πάντα).
 *
 * Μορφή payload: `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`. Το πρόθεμα
 * έκδοσης ελέγχεται πραγματικά, ώστε ένα μελλοντικό `v2` (άλλος
 * αλγόριθμος ή άλλο key derivation) να μην αποκρυπτογραφηθεί λάθος ως v1.
 */
@Injectable()
export class TokenCipher {
  private readonly key: Buffer;

  constructor(config: AppConfigService) {
    const rawKey = config.tokenEncryptionKey;

    // Το zod schema έχει ήδη επικυρώσει το env, αλλά δεν το εμπιστευόμαστε
    // τυφλά: το κλειδί μπορεί να φτάσει εδώ και από άλλο μονοπάτι (tests,
    // μελλοντικό provider). Έλεγχος ξανά, καθαρό σφάλμα στο construction.
    if (typeof rawKey !== 'string' || !KEY_PATTERN.test(rawKey)) {
      throw new InvalidEncryptionKeyError();
    }

    const key = Buffer.from(rawKey, 'hex');
    if (key.length !== KEY_BYTES) {
      throw new InvalidEncryptionKeyError();
    }

    this.key = key;
  }

  /** Επιστρέφει `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`. */
  encrypt(plaintext: string): string {
    // Τυχαίο IV ανά κλήση — ποτέ σταθερό, ποτέ counter.
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return [
      PAYLOAD_VERSION,
      iv.toString('base64'),
      authTag.toString('base64'),
      ciphertext.toString('base64'),
    ].join(':');
  }

  /** Αντίστροφο του `encrypt`. Οποιαδήποτε αποτυχία → `TokenDecryptionError`. */
  decrypt(payload: string): string {
    if (typeof payload !== 'string') {
      throw new TokenDecryptionError();
    }

    const segments = payload.split(':');
    if (segments.length !== PAYLOAD_SEGMENTS) {
      throw new TokenDecryptionError();
    }

    const [version, ivPart, authTagPart, ciphertextPart] = segments;
    if (version !== PAYLOAD_VERSION) {
      throw new TokenDecryptionError();
    }

    const iv = decodeStrictBase64(ivPart);
    const authTag = decodeStrictBase64(authTagPart);
    const ciphertext = decodeStrictBase64(ciphertextPart);

    if (
      iv === null ||
      authTag === null ||
      ciphertext === null ||
      iv.length !== IV_BYTES ||
      authTag.length !== AUTH_TAG_BYTES
    ) {
      throw new TokenDecryptionError();
    }

    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, iv);
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
      return plaintext.toString('utf8');
    } catch {
      // Το αρχικό σφάλμα του node δεν προωθείται ούτε ως `cause` — δεν
      // θέλουμε λεπτομέρειες αιτίας σε logs ή σε upstream handlers.
      throw new TokenDecryptionError();
    }
  }
}
