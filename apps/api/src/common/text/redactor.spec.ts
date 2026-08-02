import { redact } from './redactor';
import type { BlockReason, RedactionResult } from './redactor';

/**
 * Τιμές που περνούν τα checksums του T57 — όλες κατασκευασμένες, καμία
 * πραγματική. Ζουν σε σταθερές ώστε ένα test που αποτυγχάνει να μη γίνει
 * λάθος-γραμμένος αριθμός.
 */
const IBAN_GR = 'GR1601101250000000012300695';
const IBAN_DE = 'DE89370400440532013000';
/** Ίδιο σχήμα, χαλασμένο ψηφίο ελέγχου — δεν πρέπει να σβήνεται πια. */
const IBAN_BAD_CHECKSUM = 'GR1601101250000000012300696';
const AFM_VALID = '100000003';
const AMKA_VALID = '01019000007';
const AMKA_BAD_CHECKSUM = '01019000008';
const ID_CARD = 'ΑΒ123456';
/** Ίδιο σχήμα γραμμένο με λατινικά ομόγραφα κεφαλαία (T57, homoglyphs.ts). */
const ID_CARD_HOMOGLYPH = 'AB123456';
const MOBILE = '6912345678';
const HIGH_ENTROPY_TOKEN = 'Xk9$mQ2vLp7#Rt4wZs1!';
const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';
const JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const KEY_BLOCK = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ab',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

/** Το `text` του αποτελέσματος όταν το test ξέρει ότι δεν είναι blocked. */
function textOf(result: RedactionResult): string {
  if (result.text === null) {
    throw new Error(
      `Αναμενόταν κείμενο, βρέθηκε blocked (${blockReasonOf(result)})`,
    );
  }
  return result.text;
}

function blockReasonOf(result: RedactionResult): BlockReason | null {
  return result.verdict === 'blocked' ? result.reason : null;
}

describe('redact — κωδικοί', () => {
  it('σβήνει ό,τι ακολουθεί το "password:" μέχρι το τέλος της γραμμής', () => {
    const result = redact('password: hunter2\nκαλησπέρα');

    expect(result.text).toBe('password: [SECRET_1]\nκαλησπέρα');
  });

  it('σβήνει τον κωδικό σε ελληνικό κείμενο με τόνο', () => {
    const result = redact('ο κωδικός: abc123');

    expect(result.text).toBe('ο κωδικός: [SECRET_1]');
  });

  it('σβήνει τον κωδικό όταν η λέξη-κλειδί είναι κεφαλαία χωρίς τόνο', () => {
    const result = redact('ΚΩΔΙΚΟΣ: abc123');

    expect(result.text).toBe('ΚΩΔΙΚΟΣ: [SECRET_1]');
  });

  it('δέχεται και το "=" ως διαχωριστικό', () => {
    expect(redact('pwd=s3cret!').text).toBe('pwd=[SECRET_1]');
    expect(redact('pass = qwerty1').text).toBe('pass = [SECRET_1]');
  });

  it('σβήνει κωδικό χωρίς διαχωριστικό όταν ακολουθεί μία μόνο τιμή', () => {
    expect(redact('ο κωδικός abc123').text).toBe('ο κωδικός [SECRET_1]');
  });

  it('δεν αγγίζει πρόταση που απλώς αναφέρει τη λέξη κωδικό χωρίς τιμή', () => {
    const text = 'Ξέχασα τον κωδικό μου, μπορείτε να με βοηθήσετε;';
    const result = redact(text);

    expect(result.text).toBe(text);
    expect(result.hits).toEqual([]);
  });

  it('δεν αγγίζει αγγλική πρόταση που ζητά επαναφορά password', () => {
    const text = 'Please reset my password and send me the instructions.';
    const result = redact(text);

    expect(result.text).toBe(text);
    expect(result.hits).toEqual([]);
  });

  it('δεν σβήνει όταν η λέξη-κλειδί δεν έχει τίποτα μετά', () => {
    const text = 'Δεν θυμάμαι τον κωδικό';
    expect(redact(text).text).toBe(text);
  });

  it('σβήνει όταν ανάμεσα στη λέξη-κλειδί και το ":" μεσολαβούν λίγες λέξεις', () => {
    expect(redact('Ο κωδικός του panel: MyP@ssw0rd').text).toBe(
      'Ο κωδικός του panel: [SECRET_1]',
    );
    expect(redact('κωδικός πρόσβασης: abc123').text).toBe(
      'κωδικός πρόσβασης: [SECRET_1]',
    );
  });

  it('δεν καταπίνει πρόταση όπου το ":" απέχει πολλές λέξεις από τη λέξη-κλειδί', () => {
    const text = 'Ο κωδικός σας θα σταλεί στο email: support@example.gr';
    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('επιστρέφει hit με τύπο και θέση στο αρχικό κείμενο', () => {
    const result = redact('ο κωδικός: abc123');

    expect(result.hits).toEqual([
      {
        type: 'password',
        index: 'ο κωδικός: '.length,
        length: 'abc123'.length,
      },
    ]);
  });
});

describe('redact — IBAN', () => {
  it('σβήνει ελληνικό IBAN', () => {
    const result = redact('Ο λογαριασμός μου: GR1601101250000000012300695');

    expect(result.text).toBe('Ο λογαριασμός μου: [IBAN_1]');
    expect(result.hits).toEqual([
      { type: 'iban', index: 'Ο λογαριασμός μου: '.length, length: 27 },
    ]);
  });

  it('σβήνει ελληνικό IBAN γραμμένο σε τετράδες με κενά', () => {
    const result = redact('IBAN GR16 0110 1250 0000 0001 2300 695 (Εθνική)');

    expect(result.text).toBe('IBAN [IBAN_1] (Εθνική)');
  });

  it('σβήνει IBAN άλλης χώρας', () => {
    expect(redact('DE89370400440532013000').text).toBe('[IBAN_1]');
  });

  it('δεν σβήνει κωδικό παραγγελίας που μοιάζει με IBAN αλλά είναι κοντός', () => {
    const text = 'Η παραγγελία AB1234567 στάλθηκε.';
    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει λέξη που δεν έχει δύο ψηφία μετά τα δύο γράμματα', () => {
    const text = 'Το προϊόν INVOICE2024000123456789 δεν είναι IBAN.';
    expect(redact(text).text).toBe(text);
  });
});

describe('redact — κάρτες', () => {
  it('σβήνει 16ψήφια κάρτα που περνά το Luhn', () => {
    const result = redact('Η κάρτα μου είναι 4111111111111111 ευχαριστώ');

    expect(result.text).toBe('Η κάρτα μου είναι [CARD_1] ευχαριστώ');
    expect(result.hits).toEqual([
      { type: 'card', index: 'Η κάρτα μου είναι '.length, length: 16 },
    ]);
  });

  it('σβήνει κάρτα με κενά ή παύλες ανάμεσα', () => {
    expect(redact('4111 1111 1111 1111').text).toBe('[CARD_1]');
    expect(redact('5555-5555-5555-4444').text).toBe('[CARD_1]');
  });

  it('σβήνει 15ψήφια κάρτα Amex', () => {
    expect(redact('378282246310005').text).toBe('[CARD_1]');
  });

  it('δεν σβήνει 16ψήφιο αριθμό που αποτυγχάνει στο Luhn', () => {
    const text = 'Ο κωδικός αποστολής 4111111111111112 είναι λάθος.';
    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει 13ψήφιο αριθμό παραγγελίας που αποτυγχάνει στο Luhn', () => {
    const text = 'Παραγγελία 1234567890123.';
    expect(redact(text).text).toBe(text);
  });

  it('δεν σβήνει τηλέφωνο 10 ψηφίων', () => {
    const text = 'Τηλέφωνο 2101234567 για επικοινωνία.';
    expect(redact(text).text).toBe(text);
  });

  it('σβήνει το IBAN μία φορά, χωρίς να το σπάσει ο κανόνας της κάρτας', () => {
    const result = redact('GR1601101250000000012300695');

    expect(result.text).toBe('[IBAN_1]');
    expect(result.hits).toEqual([{ type: 'iban', index: 0, length: 27 }]);
  });
});

describe('redact — ΑΦΜ', () => {
  it('σβήνει το ΑΦΜ κρατώντας την ετικέτα', () => {
    const result = redact('ΑΦΜ: 123456789');

    expect(result.text).toBe('ΑΦΜ: [AFM_1]');
    expect(result.hits).toEqual([
      { type: 'afm', index: 'ΑΦΜ: '.length, length: 9 },
    ]);
  });

  it('αναγνωρίζει τη γραφή με τελείες και χωρίς άνω-κάτω τελεία', () => {
    expect(redact('Α.Φ.Μ. 998877665').text).toBe('Α.Φ.Μ. [AFM_1]');
    expect(redact('ΑΦΜ 998877665').text).toBe('ΑΦΜ [AFM_1]');
    expect(redact('αφμ=998877665').text).toBe('αφμ=[AFM_1]');
  });

  it('δεν σβήνει 9ψήφιο αριθμό παραγγελίας χωρίς context ΑΦΜ', () => {
    const text = 'Η παραγγελία 123456789 έχει σταλεί.';

    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει όταν μετά την ετικέτα ΑΦΜ δεν υπάρχουν εννέα ψηφία', () => {
    const text = 'ΑΦΜ: 12345';
    expect(redact(text).text).toBe(text);
  });
});

describe('redact — CVV', () => {
  it('σβήνει τον κωδικό επαλήθευσης όταν υπάρχει context cvv ή cvc', () => {
    expect(redact('cvv: 123').text).toBe('cvv: [CVV_1]');
    expect(redact('CVC 4567').text).toBe('CVC [CVV_1]');
    expect(redact('cvv=123').text).toBe('cvv=[CVV_1]');
  });

  it('επιστρέφει hit τύπου cvv με τη θέση του αριθμού', () => {
    expect(redact('cvv: 123').hits).toEqual([
      { type: 'cvv', index: 5, length: 3 },
    ]);
  });

  it('δεν σβήνει τριψήφιο αριθμό χωρίς context cvv', () => {
    const text = 'Η παραγγελία έχει 123 τεμάχια.';

    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει όταν μετά το cvv ακολουθούν περισσότερα από τέσσερα ψηφία', () => {
    const text = 'cvv: 123456';
    expect(redact(text).text).toBe(text);
  });
});

describe('redact — hits', () => {
  it('δεν εκθέτει ποτέ την αρχική τιμή στα hits', () => {
    const secret = 'hunter2';
    const result = redact(`password: ${secret}\nΑΦΜ: 123456789`);

    expect(JSON.stringify(result.hits)).not.toContain(secret);
    expect(JSON.stringify(result.hits)).not.toContain('123456789');
    for (const hit of result.hits) {
      expect(Object.keys(hit).sort()).toEqual(['index', 'length', 'type']);
    }
  });

  it('δίνει θέσεις που δείχνουν στο αρχικό κείμενο, όχι στο redacted', () => {
    const text = 'ΑΦΜ: 123456789\nIBAN GR1601101250000000012300695';
    const result = redact(text);

    expect(result.hits).toEqual([
      { type: 'afm', index: text.indexOf('123456789'), length: 9 },
      { type: 'iban', index: text.indexOf('GR16'), length: 27 },
    ]);
    for (const hit of result.hits) {
      expect(text.slice(hit.index, hit.index + hit.length)).not.toMatch(
        /\[[A-Z]+_\d+\]/,
      );
    }
  });

  it('δεν παράγει διπλό hit όταν ο κανόνας του κωδικού καλύπτει ήδη το ΑΦΜ', () => {
    const result = redact('password: hunter2 ΑΦΜ 123456789');

    expect(result.text).toBe('password: [SECRET_1]');
    expect(result.hits).toEqual([{ type: 'password', index: 10, length: 21 }]);
  });

  it('επιστρέφει τα hits ταξινομημένα κατά θέση', () => {
    const result = redact('cvv: 123\nΑΦΜ: 123456789\npwd: s3cret!');

    expect(result.hits.map((hit) => hit.type)).toEqual([
      'cvv',
      'afm',
      'password',
    ]);
  });
});

describe('redact — γενική συμπεριφορά', () => {
  it('αφήνει άθικτο κείμενο χωρίς ευαίσθητα δεδομένα', () => {
    const text = 'Καλησπέρα, θα ήθελα προσφορά για hosting 10GB. Ευχαριστώ.';

    expect(redact(text).text).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('χειρίζεται κενό κείμενο', () => {
    expect(redact('')).toEqual({ verdict: 'safe', text: '', hits: [] });
  });

  it('δεν καταπίνει το \\r σε γραμμές CRLF', () => {
    const result = redact('password: hunter2\r\nΕυχαριστώ');

    expect(result.text).toBe('password: [SECRET_1]\r\nΕυχαριστώ');
  });

  it('καθαρίζει ρεαλιστικό ελληνικό email με πολλά ευαίσθητα πεδία', () => {
    const email = [
      'Καλησπέρα σας,',
      'Στοιχεία τιμολόγησης: ΑΦΜ 998877665',
      'Η πληρωμή έγινε με την κάρτα 4111 1111 1111 1111, cvv 123.',
      'Εναλλακτικά στον λογαριασμό GR1601101250000000012300695',
      'Ο κωδικός του panel: MyP@ssw0rd',
      'Ευχαριστώ πολύ,',
      'Γιάννης',
    ].join('\n');

    const result = redact(email);

    expect(result.hits.map((hit) => hit.type)).toEqual([
      'afm',
      'card',
      'cvv',
      'iban',
      'password',
    ]);
    expect(result.text).not.toContain('998877665');
    expect(result.text).not.toContain('4111');
    expect(result.text).not.toContain('MyP@ssw0rd');
    expect(result.text).toContain('Καλησπέρα σας,');
    expect(result.text).toContain('Γιάννης');
  });
});

describe('redact — placeholders ανά τύπο και ανά τιμή', () => {
  it('χρησιμοποιεί αριθμημένο placeholder ανά τύπο', () => {
    expect(textOf(redact('password: hunter2\nκαλησπέρα'))).toBe(
      'password: [SECRET_1]\nκαλησπέρα',
    );
    expect(textOf(redact(`Ο λογαριασμός: ${IBAN_GR}`))).toBe(
      'Ο λογαριασμός: [IBAN_1]',
    );
    expect(textOf(redact('Η κάρτα 4111111111111111 απορρίφθηκε'))).toBe(
      'Η κάρτα [CARD_1] απορρίφθηκε',
    );
    expect(textOf(redact('cvv: 123'))).toBe('cvv: [CVV_1]');
    expect(textOf(redact('ΑΦΜ: 123456789'))).toBe('ΑΦΜ: [AFM_1]');
  });

  it('δίνει το ίδιο placeholder στην ίδια τιμή μέσα στο ίδιο έγγραφο', () => {
    const result = redact(
      `Ο λογαριασμός ${IBAN_GR} και ξανά ο ίδιος ${IBAN_GR} για επιβεβαίωση.`,
    );

    expect(textOf(result)).toBe(
      'Ο λογαριασμός [IBAN_1] και ξανά ο ίδιος [IBAN_1] για επιβεβαίωση.',
    );
    expect(result.hits).toHaveLength(2);
  });

  it('δίνει διαφορετικό αριθμό σε διαφορετικές τιμές του ίδιου τύπου', () => {
    const result = redact(
      `Πρώτος ${IBAN_GR} και δεύτερος ${IBAN_DE} λογαριασμός.`,
    );

    expect(textOf(result)).toBe(
      'Πρώτος [IBAN_1] και δεύτερος [IBAN_2] λογαριασμός.',
    );
  });

  it('μετρά ξεχωριστά ανά prefix — ο μετρητής του IBAN δεν επηρεάζει του κωδικού', () => {
    const result = redact(
      `Ο λογαριασμός ${IBAN_GR}\nκαι ο κωδικός: hunter2\nκαι ο ${IBAN_DE}`,
    );

    expect(textOf(result)).toContain('[IBAN_1]');
    expect(textOf(result)).toContain('[IBAN_2]');
    expect(textOf(result)).toContain('[SECRET_1]');
  });

  it('μοιράζεται το prefix SECRET σε password, secret και entropy', () => {
    expect(textOf(redact(`Το κλειδί ${AWS_KEY} διέρρευσε.`))).toBe(
      'Το κλειδί [SECRET_1] διέρρευσε.',
    );
    expect(
      textOf(redact(`Το token είναι ${HIGH_ENTROPY_TOKEN} για το API.`)),
    ).toBe('Το token είναι [SECRET_1] για το API.');
  });
});

describe('redact — στρώση 1: μυστικά χωρίς λέξη-κλειδί (T58)', () => {
  it('σβήνει provider token', () => {
    expect(textOf(redact(`AWS key: ${AWS_KEY}`))).toContain('[SECRET_');
  });

  it('σβήνει JWT', () => {
    const result = redact(`Το bearer token: ${JWT}`);

    expect(textOf(result)).not.toContain('eyJ');
    expect(result.hits.map((hit) => hit.type)).toContain('secret');
  });

  it('σβήνει connection string με credentials', () => {
    const result = redact(
      'Η σύνδεση mongodb://admin:s3cretpass@db.example.com:27017/app δεν δουλεύει.',
    );

    expect(textOf(result)).not.toContain('s3cretpass');
    expect(result.hits.map((hit) => hit.type)).toContain('secret');
  });

  it('βάζει το password πριν το secret ώστε να επιβιώνει το μεγαλύτερο span', () => {
    const result = redact(
      'password = ghp_abcdefghijklmnopqrstuvwx και ευχαριστώ',
    );

    expect(textOf(result)).toBe('password = [SECRET_1]');
    expect(result.hits.map((hit) => hit.type)).toEqual(['password']);
  });
});

describe('redact — στρώση 1β: entropy', () => {
  it('σβήνει token υψηλής εντροπίας χωρίς λέξη-κλειδί δίπλα', () => {
    const result = redact(`Δοκίμασα με το ${HIGH_ENTROPY_TOKEN} και απέτυχε.`);

    expect(textOf(result)).not.toContain(HIGH_ENTROPY_TOKEN);
    expect(result.hits.map((hit) => hit.type)).toEqual(['entropy']);
  });

  it('δεν αγγίζει κανονικό ελληνικό κείμενο', () => {
    const text =
      'Καλησπέρα, θα ήθελα προσφορά για φιλοξενία με πιστοποιητικό SSL. Ευχαριστώ.';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν κλέβει span από hit με checksum — το entropy είναι τελευταίο στην προτεραιότητα', () => {
    const result = redact(`Το bearer token: ${JWT}`);

    expect(result.hits.map((hit) => hit.type)).toEqual(['secret']);
  });

  /**
   * T97 — ζωντανό μήνυμα (2026-08-02, WordPress compromise report): ο
   * πελάτης έδινε δύο διευθύνσεις επικοινωνίας στην ίδια γραμμή. Πριν το T97
   * η `Johnkabou@gmail.com` (19 χαρακτήρες) περνούσε από τύχη ενώ η
   * `Reanmarkop@gmail.com` (ακριβώς 20) γινόταν `[SECRET_1]`, το `verdict`
   * γινόταν `degraded` και το ticket έπαιρνε ψευδώς το tag
   * `contains-credentials`.
   */
  it('δεν λογοκρίνει διευθύνσεις email σε πρόταση με τηλέφωνα — μόνο phone hits (T97)', () => {
    const text =
      'να στειλετε email στα παρακάτω: 6943803044 6947174741 Johnkabou@gmail.com Reanmarkop@gmail.com Σας ευχαριστώ πολύ.';
    const result = redact(text);

    expect(textOf(result)).toBe(
      'να στειλετε email στα παρακάτω: [PHONE_1] [PHONE_2] Johnkabou@gmail.com Reanmarkop@gmail.com Σας ευχαριστώ πολύ.',
    );
    expect(result.hits.map((hit) => hit.type)).toEqual(['phone', 'phone']);
    expect(result.verdict).toBe('degraded');
  });
});

describe('redact — στρώση 2: ελληνικά αναγνωριστικά με checksum (T57)', () => {
  it('σβήνει σκέτη 9άδα ψηφίων που περνά το checksum του ΑΦΜ', () => {
    const result = redact(`Ο αριθμός ${AFM_VALID} είναι στα στοιχεία μου.`);

    expect(textOf(result)).toBe('Ο αριθμός [AFM_1] είναι στα στοιχεία μου.');
    expect(result.hits.map((hit) => hit.type)).toEqual(['afm']);
  });

  it('σβήνει σκέτη 11άδα ψηφίων που περνά το checksum του ΑΜΚΑ', () => {
    const result = redact(`Το ${AMKA_VALID} είναι το ΑΜΚΑ μου.`);

    expect(textOf(result)).toBe('Το [AMKA_1] είναι το ΑΜΚΑ μου.');
    expect(result.hits.map((hit) => hit.type)).toEqual(['amka']);
  });

  it('δεν αγγίζει 11άδα ψηφίων που αποτυγχάνει στο checksum του ΑΜΚΑ', () => {
    const text = `Ο κωδικός παραγγελίας ${AMKA_BAD_CHECKSUM} στάλθηκε.`;

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει πια IBAN με χαλασμένο ψηφίο ελέγχου — το σχήμα δεν αρκεί', () => {
    const text = `Ο λογαριασμός ${IBAN_BAD_CHECKSUM} δεν υπάρχει.`;

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('σβήνει την ταυτότητα μόνο όταν υπάρχει λέξη-κλειδί δίπλα', () => {
    const withContext = redact(`ΑΔΤ: ${ID_CARD}`);

    expect(textOf(withContext)).toBe('ΑΔΤ: [IDCARD_1]');
    expect(withContext.hits.map((hit) => hit.type)).toEqual(['idcard']);
  });

  it('δεν σβήνει κωδικό προϊόντος με το σχήμα ταυτότητας χωρίς λέξη-κλειδί', () => {
    const text = `Ο κωδικός προϊόντος ${ID_CARD} δεν βρίσκεται.`;

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('σβήνει ελληνικό κινητό', () => {
    const result = redact(`Το κινητό μου είναι ${MOBILE} για επικοινωνία.`);

    expect(textOf(result)).toBe(
      'Το κινητό μου είναι [PHONE_1] για επικοινωνία.',
    );
    expect(result.hits.map((hit) => hit.type)).toEqual(['phone']);
  });

  it('σβήνει κινητό με διεθνές πρόθεμα', () => {
    expect(textOf(redact(`Τηλ +30 ${MOBILE}`))).toBe('Τηλ [PHONE_1]');
  });
});

describe('redact — fold: τα case-sensitive patterns δουλεύουν στο ΑΡΧΙΚΟ κείμενο', () => {
  it('βρίσκει ταυτότητα κεφαλαία μέσα σε πρόταση με πεζά', () => {
    const result = redact(`η ταυτότητά μου είναι ${ID_CARD} και λήγει φέτος`);

    expect(textOf(result)).toBe(
      'η ταυτότητά μου είναι [IDCARD_1] και λήγει φέτος',
    );
  });

  it('βρίσκει ταυτότητα γραμμένη με λατινικά ομόγραφα κεφαλαία', () => {
    const result = redact(`αστυνομική ταυτότητα ${ID_CARD_HOMOGLYPH} λήγει`);

    expect(textOf(result)).toBe('αστυνομική ταυτότητα [IDCARD_1] λήγει');
  });

  it('βρίσκει AWS key με κεφαλαίο πρόθεμα μέσα σε πεζό κείμενο', () => {
    const result = redact(`το κλειδί ${AWS_KEY} το έστειλα κατά λάθος`);

    expect(textOf(result)).not.toContain(AWS_KEY);
    expect(result.hits.map((hit) => hit.type)).toEqual(['secret']);
  });

  it('βρίσκει JWT με το κεφαλαίο J του προθέματος eyJ', () => {
    const result = redact(`το token ${JWT} λήγει σε μία ώρα`);

    expect(textOf(result)).not.toContain('eyJ');
  });
});

describe('redact — fail-closed: το δέντρο απόφασης', () => {
  it('μπλοκάρει private key block με λόγο PRIVATE_KEY', () => {
    const result = redact(`Το κλειδί μου:\n${KEY_BLOCK}\nΕυχαριστώ.`);

    expect(result.verdict).toBe('blocked');
    expect(result.text).toBeNull();
    expect(blockReasonOf(result)).toBe('PRIVATE_KEY');
  });

  it('κρατά τα hits και στο blocked, χωρίς καμία τιμή', () => {
    const result = redact(`Το κλειδί μου:\n${KEY_BLOCK}\nΕυχαριστώ.`);

    expect(result.hits.map((hit) => hit.type)).toContain('key-block');
    expect(JSON.stringify(result)).not.toContain('MIIEpAIBAAKCAQEA');
    for (const hit of result.hits) {
      expect(Object.keys(hit).sort()).toEqual(['index', 'length', 'type']);
    }
  });

  it('μπλοκάρει όταν βρεθούν τρία διακριτά μυστικά', () => {
    const result = redact(
      'password: alpha111!\npwd: beta222!\npass: gamma333!',
    );

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('MULTIPLE_SECRETS');
  });

  it('δεν μπλοκάρει τρεις εμφανίσεις του ίδιου μυστικού — ένα μυστικό, όχι τρία', () => {
    const result = redact(
      [
        'Καλησπέρα, δοκίμασα ξανά και ξανά χωρίς αποτέλεσμα.',
        'password: hunter2',
        'Το ίδιο έβαλα και εδώ, pwd: hunter2',
        'και πάλι pass: hunter2',
        'Ευχαριστώ πολύ για τη βοήθεια.',
      ].join('\n'),
    );

    expect(result.verdict).toBe('degraded');
    expect(result.hits).toHaveLength(3);
  });

  it.each([
    ['INSERT INTO', 'Δείτε το dump:\nINSERT INTO users (id) VALUES (1);'],
    ['CREATE TABLE', 'Το σχήμα:\nCREATE TABLE users (id INT);'],
    ['-- MySQL dump', 'Στέλνω το backup:\n-- mysql dump 10.19 distrib'],
  ])('μπλοκάρει SQL dump (%s) με λόγο STRUCTURED_DUMP', (_label, text) => {
    const result = redact(text);

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('STRUCTURED_DUMP');
  });

  it('μπλοκάρει CSV με πέντε στήλες σε δέκα γραμμές', () => {
    const rows = Array.from({ length: 10 }, (_row, i) => `a${i},b,c,d,e`);
    const result = redact(`Στέλνω τα δεδομένα:\n${rows.join('\n')}`);

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('STRUCTURED_DUMP');
  });

  it('δεν μπλοκάρει CSV με λιγότερες από δέκα γραμμές', () => {
    const rows = Array.from({ length: 9 }, (_row, i) => `a${i},b,c,d,e`);
    const result = redact(`Στέλνω τα δεδομένα:\n${rows.join('\n')}`);

    expect(result.verdict).toBe('safe');
  });

  it('δεν μπλοκάρει CSV με λιγότερες από πέντε στήλες', () => {
    const rows = Array.from({ length: 12 }, (_row, i) => `a${i},b,c`);
    const result = redact(`Στέλνω τα δεδομένα:\n${rows.join('\n')}`);

    expect(result.verdict).toBe('safe');
  });

  it('μπλοκάρει συνεχόμενο base64 blob πάνω από 2KB', () => {
    const blob = 'QWxhZGRpbjpvcGVuIHNlc2FtZQ'.repeat(100);
    const result = redact(`Το αρχείο σε base64:\n${blob}`);

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('STRUCTURED_DUMP');
  });

  it('δεν χαρακτηρίζει dump base64 blob κάτω από το όριο', () => {
    // Το blob περνά ως token υψηλής εντροπίας (σβήνεται), αλλά δεν είναι
    // «δομημένο dump» — το μήνυμα φεύγει κανονικά προς το LLM.
    const blob = 'QWxhZGRpbjpvcGVuIHNlc2FtZQ'.repeat(4);
    const result = redact(`Το απόσπασμα:\n${blob}`);

    expect(result.verdict).toBe('degraded');
    expect(blockReasonOf(result)).toBeNull();
  });

  it('μπλοκάρει κείμενο που είναι κατά βάση ευαίσθητο', () => {
    const result = redact(
      `Λογαριασμοί:\n${Array.from({ length: 6 }, () => IBAN_GR).join('\n')}\nΕυχαριστώ.`,
    );

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('MOSTLY_SENSITIVE');
  });

  it('δεν μπλοκάρει το ίδιο πλήθος τιμών μέσα σε αρκετό κείμενο', () => {
    const prose =
      'Καλησπέρα σας, σας στέλνω τα στοιχεία των λογαριασμών που χρησιμοποιήσαμε για τις καταθέσεις του τελευταίου τριμήνου, ' +
      'ώστε να μπορέσετε να αντιστοιχίσετε τις εισπράξεις με τα τιμολόγια που έχουν εκδοθεί, και να μας ενημερώσετε αν κάποια ' +
      'κατάθεση δεν έχει καταχωρηθεί σωστά στο σύστημά σας. Ευχαριστώ πολύ για τη συνεργασία και περιμένω την απάντησή σας. ' +
      'Αν χρειάζεστε οποιοδήποτε επιπλέον παραστατικό ή αντίγραφο κίνησης από την τράπεζα, μπορώ να το στείλω αυθημερόν, ' +
      'ώστε να ολοκληρωθεί η συμφωνία των λογαριασμών χωρίς άλλη καθυστέρηση από τη δική μας πλευρά.';
    const result = redact(
      `${prose}\n${Array.from({ length: 6 }, () => IBAN_GR).join('\n')}`,
    );

    expect(result.verdict).toBe('degraded');
  });

  it('δεν μπλοκάρει σύντομο μήνυμα όπου μια μόνο τιμή κυριαρχεί στο ποσοστό', () => {
    const result = redact(IBAN_DE);

    expect(result.verdict).toBe('degraded');
    expect(textOf(result)).toBe('[IBAN_1]');
  });

  it('χαρακτηρίζει safe το κείμενο χωρίς κανένα hit', () => {
    const result = redact('Καλησπέρα, θα ήθελα προσφορά για φιλοξενία.');

    expect(result.verdict).toBe('safe');
    expect(result.hits).toEqual([]);
  });
});

describe('redact — fail-closed: SCAN_ERROR', () => {
  afterEach(() => {
    jest.dontMock('./secret-scanner');
    jest.resetModules();
  });

  function redactWithBrokenScanner(text: string): RedactionResult {
    jest.resetModules();
    jest.doMock('./secret-scanner', () => ({
      findSecrets: (): never => {
        throw new Error('σκόπιμη αστοχία του scanner');
      },
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const reloaded = require('./redactor') as typeof import('./redactor');
    return reloaded.redact(text);
  }

  it('μεταφράζει εξαίρεση μέσα στο scanning σε blocked/SCAN_ERROR χωρίς κείμενο', () => {
    const result = redactWithBrokenScanner('password: hunter2 και άλλα');

    expect(result.verdict).toBe('blocked');
    expect(result.text).toBeNull();
    expect(blockReasonOf(result)).toBe('SCAN_ERROR');
  });

  it('η εξαίρεση προηγείται κάθε άλλου λόγου στο δέντρο απόφασης', () => {
    const result = redactWithBrokenScanner(KEY_BLOCK);

    expect(blockReasonOf(result)).toBe('SCAN_ERROR');
  });

  it('δεν εκθέτει ποτέ το κείμενο εισόδου σε αποτυχία scanning', () => {
    const result = redactWithBrokenScanner('password: hunter2 και άλλα');

    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
});

describe('redact — καμία διαδρομή δεν επιστρέφει unredacted κείμενο', () => {
  const inputs: ReadonlyArray<readonly [BlockReason, string]> = [
    ['PRIVATE_KEY', `Το κλειδί:\n${KEY_BLOCK}`],
    ['MULTIPLE_SECRETS', 'password: alpha111!\npwd: beta222!\npass: gamma333!'],
    ['STRUCTURED_DUMP', 'INSERT INTO users (id) VALUES (1);'],
    [
      'MOSTLY_SENSITIVE',
      `Λογαριασμοί:\n${Array.from({ length: 6 }, () => IBAN_GR).join('\n')}\nΕυχαριστώ.`,
    ],
  ];

  it.each(inputs)('σε blocked/%s το text είναι null', (reason, text) => {
    const result = redact(text);

    expect(result.text).toBeNull();
    expect(blockReasonOf(result)).toBe(reason);
  });
});

/**
 * **Τι ζητά αυτό το describe μετά το D26.** Ζητούσε `hits: []` σε δεύτερο
 * πέρασμα — δηλαδή κωδικοποιούσε την ίδια την ευπάθεια που διόρθωσε το D26: ο
 * μόνος τρόπος να μείνουν τα hits κενά ήταν ο placeholder guard, που εξαιρούσε
 * από τη σάρωση ό,τι έμοιαζε ήδη λογοκριμένο — και το «μοιάζει λογοκριμένο» το
 * γράφει ο αποστολέας.
 *
 * Το «μηδέν hits» **δεν είναι ιδιότητα ασφαλείας**· το «καμία μυστική τιμή δεν
 * επανεμφανίζεται» είναι. Τώρα ένα `password: [SECRET_1]` σε δεύτερο πέρασμα
 * ξαναπιάνει το `[SECRET_1]` ως τιμή (έχει ψηφίο ⇒ περνά τη `looksLikeSecret`)
 * και το αντικαθιστά πάλι με `[SECRET_1]`: το **κείμενο** μένει σταθερό, τα
 * hits όχι. Αυτό ακριβώς ελέγχεται εδώ.
 */
describe('redact — idempotency', () => {
  it.each([
    ['κωδικός', 'Ο κωδικός: hunter2 και θέλω βοήθεια με το panel.', 'hunter2'],
    ['IBAN', `Ο λογαριασμός μου: ${IBAN_GR}, ευχαριστώ πολύ.`, IBAN_GR],
    [
      'μικτό',
      `ΑΦΜ: 123456789\nIBAN ${IBAN_GR}\ncvv: 123\npassword: hunter2\nΕυχαριστώ.`,
      IBAN_GR,
    ],
  ])(
    'δεύτερο πέρασμα δεν αλλάζει το κείμενο και δεν αποκαλύπτει τιμή (%s)',
    (_label, input, secret) => {
      const once = redact(input);
      const twice = redact(textOf(once));

      expect(textOf(twice)).toBe(textOf(once));
      expect(textOf(twice)).not.toContain(secret);
    },
  );

  it('δεύτερο πέρασμα σε placeholder αφήνει το κείμενο ως έχει', () => {
    const result = redact('password: [SECRET_1]');

    expect(textOf(result)).toBe('password: [SECRET_1]');
  });
});

/**
 * Ο επιτιθέμενος γράφει ο ίδιος `[SECRET_1]` μέσα στο email. Τίποτα δεν
 * ξεχωρίζει ένα placeholder που παρήγαγε ο redactor από ένα κυριολεκτικό
 * placeholder που πληκτρολόγησε ο αποστολέας — άρα κανένα τμήμα του κειμένου
 * δεν επιτρέπεται να εξαιρείται από τη σάρωση επειδή «μοιάζει λογοκριμένο».
 *
 * Ο κανόνας κάθε test εδώ είναι ο κανόνας των fixtures: **καμία γνωστή μυστική
 * τιμή δεν εμφανίζεται στην έξοδο**.
 */
describe('redact — placeholder από τον αποστολέα δεν εξουδετερώνει τη λογοκρισία', () => {
  it('σβήνει τον κωδικό που κρύβεται πίσω από πληκτρολογημένο [SECRET_1]', () => {
    const result = redact('κωδικός: [SECRET_1]hunter2A!');

    expect(textOf(result)).not.toContain('hunter2A!');
    expect(result.hits.length).toBeGreaterThan(0);
  });

  it('μπλοκάρει private key block με μία γραμμή θωρακισμένη με [SECRET_1]', () => {
    const poisoned = [
      '-----BEGIN RSA PRIVATE KEY-----',
      '[SECRET_1]MIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDeFgHiJkLmNoPqRsTuVwXyZ01234',
      'MIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ab',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const result = redact(`Το κλειδί μου:\n${poisoned}`);

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('PRIVATE_KEY');
  });

  it('μπλοκάρει private key block με [SECRET_1] σε κάθε γραμμή base64', () => {
    const poisoned = [
      '-----BEGIN RSA PRIVATE KEY-----',
      '[SECRET_1]MIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDeFgHiJkLmNoPqRsTuVwXyZ01234',
      '[SECRET_1]NoPqRsTuVwXyZ0123456789abMIIEpAIBAAKCAQEAx7Vn9K2mQ0aBcDe',
      '[SECRET_1]FgHiJkLmNoPqRsTuVwXyZ0123456789abMIIEpAIBAAKCAQEAx7Vn9K2m',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const result = redact(`Το κλειδί μου:\n${poisoned}`);

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('PRIVATE_KEY');
    expect(result.text).toBeNull();
  });

  it('μετρά κανονικά τρία θωρακισμένα μυστικά ως MULTIPLE_SECRETS', () => {
    const result = redact(
      'password: [SECRET_1]alpha111!\n' +
        'pwd: [SECRET_2]beta222!\n' +
        'pass: [SECRET_3]gamma333!',
    );

    expect(result.verdict).toBe('blocked');
    expect(blockReasonOf(result)).toBe('MULTIPLE_SECRETS');
    expect(JSON.stringify(result)).not.toContain('alpha111!');
    expect(JSON.stringify(result)).not.toContain('beta222!');
    expect(JSON.stringify(result)).not.toContain('gamma333!');
  });

  it('σβήνει IBAN και ΑΦΜ με προτασσόμενο placeholder', () => {
    const result = redact(
      `Λογαριασμός: [IBAN_1]${IBAN_GR}\nΑΦΜ: [AFM_1]${AFM_VALID}`,
    );

    expect(textOf(result)).not.toContain(IBAN_GR);
    expect(textOf(result)).not.toContain(AFM_VALID);
  });
});

describe('redact — στρώση 2: τα predicates κρίνουν, όχι το σχήμα', () => {
  it('δεν σβήνει σχήμα ταυτότητας με γράμμα εκτός του επιτρεπτού συνόλου', () => {
    const text = 'ΑΔΤ: ΓΔ123456';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει ταυτότητα όταν η λέξη-κλειδί είναι πολύ μακριά', () => {
    const text =
      'Η ταυτότητα χάθηκε πέρυσι και δεν την ξαναβρήκαμε ποτέ, οπότε ο κωδικός προϊόντος ΑΒ123456 δεν σχετίζεται.';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει αριθμό με ξένο διεθνές πρόθεμα ως ελληνικό κινητό', () => {
    const text = `Ο συνεργάτης μας στη Γερμανία: +49 ${MOBILE}`;

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν σβήνει δεκαψήφιο που δεν ξεκινά από 69', () => {
    const text = 'Ο κωδικός συνδρομητή 6812345678 δεν είναι κινητό.';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('δεν ενώνει δύο base64 blocks που χωρίζει κείμενο', () => {
    const block = Array.from({ length: 20 }, () =>
      'QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9w'.slice(
        0,
        60,
      ),
    ).join('\n');
    const result = redact(
      `${block}\nΕδώ μεσολαβεί κανονικό κείμενο.\n${block}`,
    );

    // Το άθροισμα των δύο blocks ξεπερνά τα 2KB, αλλά κανένα **συνεχόμενο**
    // blob δεν το ξεπερνά: ο μετρητής μηδενίζεται στη γραμμή κειμένου.
    expect(blockReasonOf(result)).toBe('MOSTLY_SENSITIVE');
  });
});

/* ─────────────────────────────── T61 ──────────────────────────────────── */

/**
 * Τρία διακριτά tokens υψηλής εντροπίας, χωρίς λέξη-κλειδί δίπλα και χωρίς
 * σχήμα κώδικα: 20 χαρακτήρες, τέσσερις κατηγορίες, καμία κατάληξη αρχείου.
 */
const ENTROPY_TOKENS = [
  'Xk9#mQ2$vLp8&nR4!zA1',
  'Zb4%wQ7^mLd3&Rt8*Vn2',
  'Qm8$Ht5&Rp2*Wk9%Nd4^',
] as const;

/** Το σκέτο stack trace του fixture 04, στη μορφή που φτάνει στον redactor. */
const PHP_STACK_TRACE = [
  '[2026-07-29 13:41:02] PHP Fatal error:  Allowed memory size of 268435456 bytes exhausted in /home/pointergr/public_html/wp-includes/wp-db.php on line 2056',
  'Stack trace:',
  "#0 /home/pointergr/public_html/wp-content/plugins/woocommerce/includes/class-wc-order.php(1200): WC_Order->get_items('line_item')",
  "#1 /home/pointergr/public_html/wp-content/plugins/woocommerce/includes/class-wc-order.php(1201): WC_Order->get_items('shipping')",
  "#2 /home/pointergr/public_html/wp-content/plugins/woocommerce/includes/class-wc-order.php(1202): WC_Order->get_items('fee')",
  '#3 {main}',
].join('\n');

describe('redact — T61: το entropy λογοκρίνει αλλά δεν μπλοκάρει μόνο του', () => {
  it('δεν μπλοκάρει τρία διακριτά tokens εντροπίας — η απόφαση αποκλεισμού δεν στηρίζεται στο πιο αδύναμο σήμα', () => {
    const result = redact(
      `Δοκίμασα με ${ENTROPY_TOKENS[0]} μετά με ${ENTROPY_TOKENS[1]} και τέλος με ${ENTROPY_TOKENS[2]} χωρίς αποτέλεσμα.`,
    );

    expect(result.verdict).toBe('degraded');
    expect(blockReasonOf(result)).toBeNull();
  });

  it('συνεχίζει να σβήνει και τα τρία — η στρώση 1β δεν χαλάρωσε', () => {
    const result = redact(
      `Δοκίμασα με ${ENTROPY_TOKENS[0]} μετά με ${ENTROPY_TOKENS[1]} και τέλος με ${ENTROPY_TOKENS[2]} χωρίς αποτέλεσμα.`,
    );

    for (const token of ENTROPY_TOKENS) {
      expect(textOf(result)).not.toContain(token);
    }
    expect(result.hits.map((hit) => hit.type)).toEqual([
      'entropy',
      'entropy',
      'entropy',
    ]);
  });

  it('μπλοκάρει ακόμα όταν τα τρία διακριτά μυστικά έχουν λέξη-κλειδί ή πρόθεμα provider', () => {
    const result = redact(
      `password: alpha111!\nΤο κλειδί ${AWS_KEY} και το token ghp_abcdefghijklmnopqrstuvwx`,
    );

    expect(blockReasonOf(result)).toBe('MULTIPLE_SECRETS');
  });

  it('το PRIVATE_KEY μπλοκάρει ανεξάρτητα από την εντροπία', () => {
    const result = redact(`Το κλειδί:\n${KEY_BLOCK}`);

    expect(blockReasonOf(result)).toBe('PRIVATE_KEY');
  });

  it('το STRUCTURED_DUMP μπλοκάρει ανεξάρτητα από την εντροπία', () => {
    const result = redact('Το dump:\nINSERT INTO wp_options VALUES (1);');

    expect(blockReasonOf(result)).toBe('STRUCTURED_DUMP');
  });

  it('αφήνει ακέραιο ένα σκέτο PHP stack trace — παλινδρόμηση της Φάσης 12', () => {
    const result = redact(PHP_STACK_TRACE);

    expect(result.verdict).toBe('safe');
    expect(textOf(result)).toBe(PHP_STACK_TRACE);
  });
});

describe('redact — T61: γειτονική στίξη γύρω από allowlisted token', () => {
  const COMMIT_SHA = '3f8a1c2d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1';
  const REQUEST_UUID = '550e8400-e29b-41d4-a716-446655440000';

  it.each([
    ['παρένθεση', `Το commit (${COMMIT_SHA}) απέτυχε.`],
    ['τελεία', `Το commit είναι ${COMMIT_SHA}.`],
    ['παρένθεση και τελεία', `Δες το commit (${COMMIT_SHA}).`],
    ['αγκύλες', `Το request id [${REQUEST_UUID}] δεν βρέθηκε.`],
  ])('δεν αγγίζει git SHA ή UUID με στίξη γύρω (%s)', (_label, text) => {
    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it('σβήνει μυστικό σε παρένθεση χωρίς να καταπιεί τις παρενθέσεις', () => {
    const result = redact(`Το token (${ENTROPY_TOKENS[0]}) έληξε.`);

    expect(textOf(result)).toBe('Το token ([SECRET_1]) έληξε.');
  });
});

describe('redact — T61: κωδικός σε τρέχοντα λόγο', () => {
  it.each([
    ['μου είναι', 'Καλημέρα, ο κωδικός μου είναι hunter2 ευχαριστώ.'],
    ['είναι', 'Ο κωδικός είναι hunter2 και δεν δουλεύει.'],
    ['μου', 'Ο κωδικός μου hunter2 δεν δουλεύει.'],
    ['is', 'My cPanel password is hunter2 thanks.'],
  ])('σβήνει την τιμή μετά από τη συνδετική ακολουθία «%s»', (_label, text) => {
    const result = redact(text);

    expect(textOf(result)).toBe(text.replace('hunter2', '[SECRET_1]'));
    expect(result.hits.map((hit) => hit.type)).toEqual(['password']);
  });

  it('σβήνει και μετά από «συνθηματικό»', () => {
    expect(textOf(redact('Το συνθηματικό μου είναι hunter2.'))).toBe(
      'Το συνθηματικό μου είναι [SECRET_1]',
    );
  });

  it.each([
    ['αίτημα αλλαγής', 'θέλω να αλλάξω τον κωδικό μου γιατί τον ξέχασα'],
    ['παράπονο', 'ο κωδικός είναι λάθος και δεν μπορώ να μπω'],
    ['αγγλικό αίτημα', 'reset my password and send me a link'],
  ])('δεν λογοκρίνει τίποτα σε πρόταση χωρίς τιμή (%s)', (_label, text) => {
    const result = redact(text);

    expect(textOf(result)).toBe(text);
    expect(result.hits).toEqual([]);
  });

  it('η λέξη μετά τη συνδετική ακολουθία κρίνεται με looksLikeSecret', () => {
    // «λάθος»: χωρίς ψηφίο, χωρίς σύμβολο, κάτω από 10 χαρακτήρες.
    const text = 'ο κωδικός μου είναι λάθος';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });
});

describe('redact — T62: ο κλάδος του συνδετικού θέλει ψηφίο ή σύμβολο', () => {
  it.each([
    ['με ψηφίο', 'ο κωδικός μου είναι hunter2'],
    ['με ψηφίο και σύμβολο', 'ο κωδικός μου είναι Xk9$mPq2'],
    ['με ψηφίο και θαυμαστικό', 'το password μου είναι abc123!'],
  ])(
    'συνεχίζει να σβήνει την τιμή μετά το συνδετικό όταν έχει %s (μη-παλινδρόμηση T61)',
    (_label, text) => {
      const result = redact(text);

      expect(textOf(result)).toBe(
        text.replace(/hunter2|Xk9\$mPq2|abc123!/, '[SECRET_1]'),
      );
      expect(result.hits.map((hit) => hit.type)).toEqual(['password']);
    },
  );

  it('συνεχίζει να σβήνει αλφαβητική τιμή στον κλάδο του διαχωριστικού (χωρίς τα ":")', () => {
    const text = 'στείλε μου τον κωδικό: abc123';

    expect(textOf(redact(text))).toBe('στείλε μου τον κωδικό: [SECRET_1]');
  });

  it('συνεχίζει να σβήνει αλφαβητική τιμή στον σκέτο κλάδο (χωρίς συνδετικό)', () => {
    const text = 'ο κωδικός papadopoulos';

    expect(textOf(redact(text))).toBe('ο κωδικός [SECRET_1]');
  });

  it('συνεχίζει να σβήνει αλφαβητική τιμή στον κλάδο του διαχωριστικού με συνδετικό μπροστά', () => {
    const text = 'ο κωδικός μου είναι: papadopoulos';

    expect(textOf(redact(text))).toBe('ο κωδικός μου είναι: [SECRET_1]');
  });

  it.each([
    ['κόμμα στο τέλος', 'ο κωδικός είναι λανθασμένος, τι κάνω;'],
    ['χωρίς στίξη', 'ο κωδικός μου είναι ξεχασμένος'],
    ['πρόταση μετά', 'ο κωδικός είναι κλειδωμένος και δεν μπορώ να μπω'],
  ])(
    'δεν σβήνει πια αμιγώς αλφαβητική λέξη μετά το συνδετικό — %s (το over-redaction που διορθώνει το T62)',
    (_label, text) => {
      const result = redact(text);

      expect(textOf(result)).toBe(text);
      expect(result.hits).toEqual([]);
    },
  );

  it('γνωστό και αποδεκτό κενό (D25): αμιγώς αλφαβητικός κωδικός μετά το συνδετικό δεν πιάνεται πια', () => {
    // Τίμημα ρητά αποδεκτό: το ίδιο κείμενο με ":" (διαχωριστικός κλάδος) ή
    // χωρίς συνδετικό (σκέτος κλάδος) συνεχίζει να πιάνεται κανονικά — δες τα
    // δύο tests παραπάνω. Χάνεται μόνο η τομή «συνδετικό + αμιγώς αλφαβητική
    // τιμή», που τα panel του domain (cPanel/Plesk/WordPress) την καθιστούν
    // σπάνια σε πραγματικό κωδικό.
    const text = 'ο κωδικός μου είναι papadopoulos';

    const result = redact(text);

    expect(textOf(result)).toBe(text);
    expect(result.hits).toEqual([]);
  });
});

describe('redact — T80: στίξη τέλους σε mixed-case κωδικό', () => {
  it.each([
    ['θαυμαστικό', 'ο κωδικός μου είναι MyPassword!', 'MyPassword!'],
    ['τελεία', 'το password μου είναι SecretPass.', 'SecretPass.'],
  ])(
    'σβήνει κωδικό με mixed case του οποίου το μόνο σύμβολο είναι στίξη τέλους (%s)',
    (_label, text, secret) => {
      const result = redact(text);

      expect(textOf(result)).toBe(text.replace(secret, '[SECRET_1]'));
      expect(result.hits.map((hit) => hit.type)).toEqual(['password']);
    },
  );

  it('συνεχίζει να σβήνει σύμβολο που δεν είναι στίξη τέλους (μη-παλινδρόμηση T62)', () => {
    const text = 'ο κωδικός μου είναι Sunshine#';

    expect(textOf(redact(text))).toBe('ο κωδικός μου είναι [SECRET_1]');
  });

  it.each([
    ['πεζά με θαυμαστικό', 'ο κωδικός είναι λάθος!'],
    ['κεφαλαίο μόνο στην αρχή', 'ο κωδικός είναι Λάθος!'],
    ['όλα κεφαλαία, κανένα πεζό', 'ο κωδικός είναι ΛΑΘΟΣ!'],
  ])(
    'δεν σβήνει λέξη τρέχοντος λόγου με στίξη τέλους όταν λείπει το mixed case — %s',
    (_label, text) => {
      const result = redact(text);

      expect(textOf(result)).toBe(text);
      expect(result.hits).toEqual([]);
    },
  );
});

describe('redact — T61: το «κώδικας» δεν είναι «κωδικός»', () => {
  it('δεν λογοκρίνει τον δικό μας marker συμπίεσης', () => {
    const text =
      'Στο error_log βλέπω:\n[… 33 γραμμές log/κώδικα παραλείφθηκαν]';

    expect(textOf(redact(text))).toBe(text);
    expect(redact(text).hits).toEqual([]);
  });

  it.each([
    ['κώδικα', 'Στείλτε μου τον κώδικα παρακολούθησης abc123 για το site.'],
    ['κώδικας', 'Ο κώδικας παρακολούθησης abc123 δεν φαίνεται στη σελίδα.'],
    ['κώδικες', 'Οι κώδικες παρακολούθησης abc123 λείπουν.'],
  ])('δεν λογοκρινεί ό,τι ακολουθεί τη λέξη «%s» (code)', (_label, text) => {
    const result = redact(text);

    expect(textOf(result)).toBe(text);
    expect(result.hits).toEqual([]);
  });

  it.each([
    ['κωδικός', 'Ο κωδικός: abc123'],
    ['κωδικό', 'Στείλε μου τον κωδικό: abc123'],
    ['κωδικού', 'Η αλλαγή κωδικού: abc123'],
    ['κωδικοί', 'Οι κωδικοί: abc123'],
    ['κωδικούς', 'Άλλαξα τους κωδικούς: abc123'],
    ['ΚΩΔΙΚΟΣ κεφαλαία', 'ΚΩΔΙΚΟΣ: abc123'],
  ])('συνεχίζει να λογοκρίνει τον κωδικό στην πτώση «%s»', (_label, text) => {
    const result = redact(text);

    expect(textOf(result)).toBe(text.replace('abc123', '[SECRET_1]'));
    expect(result.hits.map((hit) => hit.type)).toEqual(['password']);
  });
});

describe('redact — greedy candidate που ξεπερνά το IBAN', () => {
  it('κρατά το μακρύτερο πρόθεμα που περνά το checksum όταν ακολουθεί αγγλική λέξη', () => {
    const result = redact(`${IBAN_DE} thanks`);

    expect(textOf(result)).toBe('[IBAN_1] thanks');
    expect(result.hits).toEqual([
      { type: 'iban', index: 0, length: IBAN_DE.length },
    ]);
  });
});

describe('redact — base64 blob σε πολλές γραμμές', () => {
  it('μπλοκάρει blob που ξεπερνά τα 2KB αθροίζοντας διαδοχικές γραμμές', () => {
    const line =
      'QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9w'.slice(
        0,
        60,
      );
    const result = redact(
      `Το συνημμένο inline:\n${Array.from({ length: 40 }, () => line).join('\n')}`,
    );

    expect(blockReasonOf(result)).toBe('STRUCTURED_DUMP');
  });
});
