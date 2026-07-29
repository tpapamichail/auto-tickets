import { redact } from './redactor';

describe('redact — κωδικοί', () => {
  it('σβήνει ό,τι ακολουθεί το "password:" μέχρι το τέλος της γραμμής', () => {
    const result = redact('password: hunter2\nκαλησπέρα');

    expect(result.text).toBe('password: [REDACTED]\nκαλησπέρα');
  });

  it('σβήνει τον κωδικό σε ελληνικό κείμενο με τόνο', () => {
    const result = redact('ο κωδικός: abc123');

    expect(result.text).toBe('ο κωδικός: [REDACTED]');
  });

  it('σβήνει τον κωδικό όταν η λέξη-κλειδί είναι κεφαλαία χωρίς τόνο', () => {
    const result = redact('ΚΩΔΙΚΟΣ: abc123');

    expect(result.text).toBe('ΚΩΔΙΚΟΣ: [REDACTED]');
  });

  it('δέχεται και το "=" ως διαχωριστικό', () => {
    expect(redact('pwd=s3cret!').text).toBe('pwd=[REDACTED]');
    expect(redact('pass = qwerty1').text).toBe('pass = [REDACTED]');
  });

  it('σβήνει κωδικό χωρίς διαχωριστικό όταν ακολουθεί μία μόνο τιμή', () => {
    expect(redact('ο κωδικός abc123').text).toBe('ο κωδικός [REDACTED]');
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
      'Ο κωδικός του panel: [REDACTED]',
    );
    expect(redact('κωδικός πρόσβασης: abc123').text).toBe(
      'κωδικός πρόσβασης: [REDACTED]',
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

    expect(result.text).toBe('Ο λογαριασμός μου: [REDACTED]');
    expect(result.hits).toEqual([
      { type: 'iban', index: 'Ο λογαριασμός μου: '.length, length: 27 },
    ]);
  });

  it('σβήνει ελληνικό IBAN γραμμένο σε τετράδες με κενά', () => {
    const result = redact('IBAN GR16 0110 1250 0000 0001 2300 695 (Εθνική)');

    expect(result.text).toBe('IBAN [REDACTED] (Εθνική)');
  });

  it('σβήνει IBAN άλλης χώρας', () => {
    expect(redact('DE89370400440532013000').text).toBe('[REDACTED]');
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

    expect(result.text).toBe('Η κάρτα μου είναι [REDACTED] ευχαριστώ');
    expect(result.hits).toEqual([
      { type: 'card', index: 'Η κάρτα μου είναι '.length, length: 16 },
    ]);
  });

  it('σβήνει κάρτα με κενά ή παύλες ανάμεσα', () => {
    expect(redact('4111 1111 1111 1111').text).toBe('[REDACTED]');
    expect(redact('5555-5555-5555-4444').text).toBe('[REDACTED]');
  });

  it('σβήνει 15ψήφια κάρτα Amex', () => {
    expect(redact('378282246310005').text).toBe('[REDACTED]');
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

    expect(result.text).toBe('[REDACTED]');
    expect(result.hits).toEqual([{ type: 'iban', index: 0, length: 27 }]);
  });
});

describe('redact — ΑΦΜ', () => {
  it('σβήνει το ΑΦΜ κρατώντας την ετικέτα', () => {
    const result = redact('ΑΦΜ: 123456789');

    expect(result.text).toBe('ΑΦΜ: [REDACTED]');
    expect(result.hits).toEqual([
      { type: 'afm', index: 'ΑΦΜ: '.length, length: 9 },
    ]);
  });

  it('αναγνωρίζει τη γραφή με τελείες και χωρίς άνω-κάτω τελεία', () => {
    expect(redact('Α.Φ.Μ. 998877665').text).toBe('Α.Φ.Μ. [REDACTED]');
    expect(redact('ΑΦΜ 998877665').text).toBe('ΑΦΜ [REDACTED]');
    expect(redact('αφμ=998877665').text).toBe('αφμ=[REDACTED]');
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
    expect(redact('cvv: 123').text).toBe('cvv: [REDACTED]');
    expect(redact('CVC 4567').text).toBe('CVC [REDACTED]');
    expect(redact('cvv=123').text).toBe('cvv=[REDACTED]');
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
      expect(text.slice(hit.index, hit.index + hit.length)).not.toContain(
        '[REDACTED]',
      );
    }
  });

  it('δεν παράγει διπλό hit όταν ο κανόνας του κωδικού καλύπτει ήδη το ΑΦΜ', () => {
    const result = redact('password: hunter2 ΑΦΜ 123456789');

    expect(result.text).toBe('password: [REDACTED]');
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
    expect(redact('')).toEqual({ text: '', hits: [] });
  });

  it('δεν καταπίνει το \\r σε γραμμές CRLF', () => {
    const result = redact('password: hunter2\r\nΕυχαριστώ');

    expect(result.text).toBe('password: [REDACTED]\r\nΕυχαριστώ');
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
