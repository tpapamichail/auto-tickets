import { Test } from '@nestjs/testing';
import { AppConfigService } from '../../config/app-config.service';
import {
  InvalidEncryptionKeyError,
  TokenCipher,
  TokenDecryptionError,
} from './token-cipher';

const KEY_A = 'a'.repeat(64);
const KEY_B =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/** Ελάχιστο διπλό του AppConfigService — μόνο το κλειδί μας ενδιαφέρει. */
function configWithKey(key: string): AppConfigService {
  return { tokenEncryptionKey: key } as AppConfigService;
}

function cipherWithKey(key: string): TokenCipher {
  return new TokenCipher(configWithKey(key));
}

function parts(payload: string): string[] {
  return payload.split(':');
}

/** Γυρίζει ένα bit στο πρώτο byte του base64 τμήματος. */
function flipFirstByte(base64Part: string): string {
  const buffer = Buffer.from(base64Part, 'base64');
  buffer[0] ^= 0x01;
  return buffer.toString('base64');
}

function rebuild(
  original: string,
  overrides: { version?: string; iv?: string; tag?: string; data?: string },
): string {
  const [version, iv, tag, data] = parts(original);
  return [
    overrides.version ?? version,
    overrides.iv ?? iv,
    overrides.tag ?? tag,
    overrides.data ?? data,
  ].join(':');
}

describe('TokenCipher', () => {
  describe('construction', () => {
    it('δέχεται κλειδί 64 hex χαρακτήρων', () => {
      expect(() => cipherWithKey(KEY_B)).not.toThrow();
    });

    it('σκάει όταν το κλειδί είναι κοντύτερο από 32 bytes', () => {
      expect(() => cipherWithKey('a'.repeat(62))).toThrow(
        InvalidEncryptionKeyError,
      );
    });

    it('σκάει όταν το κλειδί είναι μακρύτερο από 32 bytes', () => {
      expect(() => cipherWithKey('a'.repeat(66))).toThrow(
        InvalidEncryptionKeyError,
      );
    });

    it('σκάει όταν το κλειδί δεν είναι hex', () => {
      expect(() => cipherWithKey('z'.repeat(64))).toThrow(
        InvalidEncryptionKeyError,
      );
    });

    it('σκάει όταν το κλειδί είναι κενό', () => {
      expect(() => cipherWithKey('')).toThrow(InvalidEncryptionKeyError);
    });

    it('δεν αποκαλύπτει το κλειδί στο μήνυμα σφάλματος', () => {
      const secret = 'z'.repeat(64);

      try {
        cipherWithKey(secret);
        throw new Error('έπρεπε να είχε σκάσει');
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidEncryptionKeyError);
        expect((error as Error).message).not.toContain(secret);
      }
    });

    it('παίρνει το κλειδί από το AppConfigService μέσω DI', async () => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          TokenCipher,
          { provide: AppConfigService, useValue: configWithKey(KEY_B) },
        ],
      }).compile();

      const cipher = moduleRef.get(TokenCipher);

      expect(cipher.decrypt(cipher.encrypt('token'))).toBe('token');
    });
  });

  describe('encrypt', () => {
    it('παράγει payload τεσσάρων τμημάτων με πρόθεμα έκδοσης v1', () => {
      const payload = cipherWithKey(KEY_A).encrypt('1000.abc.def');

      expect(parts(payload)).toHaveLength(4);
      expect(payload.startsWith('v1:')).toBe(true);
    });

    it('χρησιμοποιεί IV ακριβώς 12 bytes', () => {
      const [, iv] = parts(cipherWithKey(KEY_A).encrypt('token'));

      expect(Buffer.from(iv, 'base64')).toHaveLength(12);
    });

    it('χρησιμοποιεί auth tag ακριβώς 16 bytes', () => {
      const [, , tag] = parts(cipherWithKey(KEY_A).encrypt('token'));

      expect(Buffer.from(tag, 'base64')).toHaveLength(16);
    });

    it('δίνει διαφορετικό IV και ciphertext για ίδιο input', () => {
      const cipher = cipherWithKey(KEY_A);

      const first = parts(cipher.encrypt('ίδιο token'));
      const second = parts(cipher.encrypt('ίδιο token'));

      expect(first[1]).not.toBe(second[1]);
      expect(first[3]).not.toBe(second[3]);
    });

    it('δεν αφήνει το plaintext ορατό μέσα στο payload', () => {
      const payload = cipherWithKey(KEY_A).encrypt('SUPERSECRETTOKEN');

      expect(payload).not.toContain('SUPERSECRETTOKEN');
    });
  });

  describe('round-trip', () => {
    it('επιστρέφει το αρχικό κείμενο μετά από encrypt → decrypt', () => {
      const cipher = cipherWithKey(KEY_A);
      const plaintext = '1000.a1b2c3d4e5f6.7890abcdef';

      expect(cipher.decrypt(cipher.encrypt(plaintext))).toBe(plaintext);
    });

    it('διατηρεί ελληνικούς χαρακτήρες και emoji', () => {
      const cipher = cipherWithKey(KEY_A);
      const plaintext = 'κλειδί με τόνους — και emoji 🚗';

      expect(cipher.decrypt(cipher.encrypt(plaintext))).toBe(plaintext);
    });

    it('διαχειρίζεται κενό string', () => {
      const cipher = cipherWithKey(KEY_A);

      expect(cipher.decrypt(cipher.encrypt(''))).toBe('');
    });

    it('διαχειρίζεται πολύ μεγάλο token', () => {
      const cipher = cipherWithKey(KEY_A);
      const plaintext = 'x'.repeat(10_000);

      expect(cipher.decrypt(cipher.encrypt(plaintext))).toBe(plaintext);
    });

    it('δύο instances με το ίδιο κλειδί είναι συμβατά', () => {
      const payload = cipherWithKey(KEY_A).encrypt('shared');

      expect(cipherWithKey(KEY_A).decrypt(payload)).toBe('shared');
    });
  });

  describe('decrypt — αποτυχίες', () => {
    const cipher = cipherWithKey(KEY_A);
    const valid = cipher.encrypt('1000.secret.token');

    it('απορρίπτει payload κρυπτογραφημένο με άλλο κλειδί', () => {
      const foreign = cipherWithKey(KEY_B).encrypt('1000.secret.token');

      expect(() => cipher.decrypt(foreign)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει αλλοιωμένο ciphertext', () => {
      const tampered = rebuild(valid, { data: flipFirstByte(parts(valid)[3]) });

      expect(() => cipher.decrypt(tampered)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει αλλοιωμένο auth tag', () => {
      const tampered = rebuild(valid, { tag: flipFirstByte(parts(valid)[2]) });

      expect(() => cipher.decrypt(tampered)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει αλλοιωμένο IV', () => {
      const tampered = rebuild(valid, { iv: flipFirstByte(parts(valid)[1]) });

      expect(() => cipher.decrypt(tampered)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει άγνωστη έκδοση v2 αντί να την αποκρυπτογραφήσει ως v1', () => {
      const relabelled = rebuild(valid, { version: 'v2' });

      expect(() => cipher.decrypt(relabelled)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει payload χωρίς πρόθεμα έκδοσης', () => {
      const [, iv, tag, data] = parts(valid);

      expect(() => cipher.decrypt([iv, tag, data].join(':'))).toThrow(
        TokenDecryptionError,
      );
    });

    it('απορρίπτει payload με περισσότερα από τέσσερα τμήματα', () => {
      expect(() => cipher.decrypt(`${valid}:extra`)).toThrow(
        TokenDecryptionError,
      );
    });

    it('απορρίπτει κενό string', () => {
      expect(() => cipher.decrypt('')).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει σκέτα σκουπίδια χωρίς διαχωριστικά', () => {
      expect(() => cipher.decrypt('τυχαία σκουπίδια')).toThrow(
        TokenDecryptionError,
      );
    });

    it('απορρίπτει τμήματα που δεν είναι έγκυρο base64', () => {
      const tampered = rebuild(valid, { data: 'όχι base64!!' });

      expect(() => cipher.decrypt(tampered)).toThrow(TokenDecryptionError);
    });

    it('απορρίπτει IV λάθους μήκους', () => {
      const shortIv = Buffer.alloc(8).toString('base64');
      const longIv = Buffer.alloc(16).toString('base64');

      expect(() => cipher.decrypt(rebuild(valid, { iv: shortIv }))).toThrow(
        TokenDecryptionError,
      );
      expect(() => cipher.decrypt(rebuild(valid, { iv: longIv }))).toThrow(
        TokenDecryptionError,
      );
    });

    it('απορρίπτει auth tag λάθους μήκους', () => {
      const shortTag = Buffer.alloc(12).toString('base64');
      const longTag = Buffer.alloc(20).toString('base64');

      expect(() => cipher.decrypt(rebuild(valid, { tag: shortTag }))).toThrow(
        TokenDecryptionError,
      );
      expect(() => cipher.decrypt(rebuild(valid, { tag: longTag }))).toThrow(
        TokenDecryptionError,
      );
    });

    it('δίνει το ίδιο μήνυμα ανεξάρτητα από την αιτία αποτυχίας', () => {
      const messages = [
        '',
        'v2:aaa:bbb:ccc',
        rebuild(valid, { tag: flipFirstByte(parts(valid)[2]) }),
        cipherWithKey(KEY_B).encrypt('άλλο κλειδί'),
      ].map((payload) => {
        try {
          cipher.decrypt(payload);
          throw new Error('έπρεπε να είχε σκάσει');
        } catch (error) {
          expect(error).toBeInstanceOf(TokenDecryptionError);
          return (error as Error).message;
        }
      });

      expect(new Set(messages).size).toBe(1);
    });

    it('δεν βάζει το payload ούτε το κλειδί στο μήνυμα σφάλματος', () => {
      const tampered = rebuild(valid, { data: flipFirstByte(parts(valid)[3]) });

      try {
        cipher.decrypt(tampered);
        throw new Error('έπρεπε να είχε σκάσει');
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain(tampered);
        expect(message).not.toContain(parts(tampered)[3]);
        expect(message).not.toContain(KEY_A);
      }
    });
  });
});
