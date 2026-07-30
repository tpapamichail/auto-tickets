import { findSecrets } from './secret-scanner';

describe('findSecrets — key blocks', () => {
  it('εντοπίζει ολόκληρο RSA private key block ως ένα span', () => {
    const key = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEpAIBAAKCAQEA1c7+9z5Pad7OejecsQ0bu3aumnAwYwebYS==',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const text = `Γεια σας,\n${key}\nΕυχαριστώ`;

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'key-block', index: text.indexOf(key), length: key.length },
    ]);
    expect(text.slice(spans[0].index, spans[0].index + spans[0].length)).toBe(
      key,
    );
  });

  it('πιάνει κομμένο key block (χωρίς -----END-----) μέχρι το τέλος του κειμένου', () => {
    const prefix = 'Μου έστειλαν αυτό κατά λάθος:\n';
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA';
    const text = prefix + key;

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'key-block', index: prefix.length, length: key.length },
    ]);
    expect(spans[0].index + spans[0].length).toBe(text.length);
  });

  it('δεν πιάνει απλή αναφορά της λέξης "beginning" σε πρόταση', () => {
    const text = 'Ας ξεκινήσουμε από την αρχή (beginning) του project.';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — provider tokens', () => {
  it('εντοπίζει OpenAI-style κλειδί (sk-...)', () => {
    const token = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const text = `Το κλειδί μου είναι ${token} μη το μοιραστείς`;

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
    expect(text.slice(spans[0].index, spans[0].index + spans[0].length)).toBe(
      token,
    );
  });

  it('εντοπίζει Anthropic-style κλειδί (sk-ant-...)', () => {
    const token = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const text = `key=${token}`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
  });

  it('εντοπίζει GitHub personal access token (ghp_...)', () => {
    const token = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const text = `token: ${token}`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
  });

  it('εντοπίζει AWS access key (AKIA...)', () => {
    const token = 'AKIAIOSFODNN7EXAMPLE';
    const text = `AWS_ACCESS_KEY_ID=${token}`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
  });

  it('εντοπίζει Slack token (xoxb-...)', () => {
    // Τα δύο πρώτα τμήματα είναι επίτηδες γράμματα, όχι ψηφία: με ρεαλιστικό
    // σχήμα το GitHub push protection μπλοκάρει το push, παρότι το token είναι
    // συνθετικό. Το δικό μας pattern (`xox[baprs]-` + ≥16 μη-κενοί) ισχύει.
    const token = 'xoxb-notarealtoken-notarealtoken-abcdefghijklmnopqrstuvwx';
    const text = `Slack webhook token ${token} μην το δώσεις`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
  });

  it('εντοπίζει SendGrid κλειδί (SG...)', () => {
    const token = 'SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz012345';
    const text = `SENDGRID_API_KEY=${token}`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(token), length: token.length },
    ]);
  });

  it('δεν πιάνει "sk-" μέσα σε πρόταση χωρίς πραγματικό token', () => {
    const text = 'This is just a sk- prefix without anything useful after it.';
    expect(findSecrets(text)).toEqual([]);
  });

  it('δεν πιάνει πρόθεμα όταν το token που ακολουθεί είναι κάτω από 16 χαρακτήρες', () => {
    const text = 'ghp_shortone';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — JWT', () => {
  it('εντοπίζει JWT με τρία μέρη', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const text = `Authorization: Bearer ${jwt}`;

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(jwt), length: jwt.length },
    ]);
    expect(text.slice(spans[0].index, spans[0].index + spans[0].length)).toBe(
      jwt,
    );
  });

  it('δεν πιάνει "eyJ..." χωρίς τα τρία μέρη (λείπει η υπογραφή)', () => {
    const text = 'κάτι σαν eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — connection strings με credentials', () => {
  it('σβήνει ολόκληρο mysql connection string', () => {
    const conn = 'mysql://dbuser:S3cr3tPass@db.example.com:3306/wp_prod';
    const text = `DATABASE_URL=${conn}`;

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(conn), length: conn.length },
    ]);
    expect(text.slice(spans[0].index, spans[0].index + spans[0].length)).toBe(
      conn,
    );
  });

  it('εντοπίζει mongodb+srv connection string', () => {
    const conn = 'mongodb+srv://admin:hunter2@cluster0.mongodb.net/prod';
    const text = `MONGO_URI="${conn}"`;
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(conn), length: conn.length },
    ]);
  });

  it('δεν πιάνει connection string χωρίς credentials', () => {
    const text = 'mysql://db.example.com:3306/wp_prod';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — basic auth σε URL', () => {
  it('σβήνει ολόκληρο URL με βασικό auth', () => {
    const url = 'https://admin:MyP@ss1@panel.example.com/login';
    const text = `Πάτα εδώ: ${url}`;
    const spans = findSecrets(text);
    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(url), length: url.length },
    ]);
  });

  it('δεν πιάνει σκέτο https://host:port/path — κανένα span', () => {
    const text = 'Δοκίμασε το https://example.com:8080/path';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — wp-config.php', () => {
  it('σβήνει μόνο την τιμή του DB_PASSWORD, όχι ολόκληρη τη γραμμή', () => {
    const text = "define('DB_PASSWORD', 'S3cr3tRoot!');";
    const value = 'S3cr3tRoot!';

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
    expect(text.slice(spans[0].index, spans[0].index + spans[0].length)).toBe(
      value,
    );
  });

  it('δουλεύει και με διπλά εισαγωγικά, και με AUTH_KEY', () => {
    const text = 'define("AUTH_KEY", "abcDEF123-key-value-here");';
    const value = 'abcDEF123-key-value-here';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('πιάνει τα *_SALT κλειδιά', () => {
    const text = "define('NONCE_SALT', 'randomlonglooking-salt-value');";
    const value = 'randomlonglooking-salt-value';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('δεν πιάνει define() για σταθερά που δεν είναι στη λίστα', () => {
    const text = "define('WP_DEBUG', true);";
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — ini μορφή (.my.cnf)', () => {
  it('σβήνει την τιμή του password= στην αρχή γραμμής', () => {
    const text = '[client]\npassword=SuperSecret123\nuser=root';
    const value = 'SuperSecret123';

    const spans = findSecrets(text);

    expect(spans).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('δέχεται και τη σύντμηση pass=', () => {
    const text = 'pass=abc123XYZ';
    const value = 'abc123XYZ';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('δεν πιάνει password= όταν δεν είναι στην αρχή της γραμμής', () => {
    const text = 'Ο κωδικός στο αρχείο ήταν password=abc123 λέει ο πελάτης';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — WHM / cPanel / Plesk tokens', () => {
  it('εντοπίζει WHM API Token με ετικέτα', () => {
    const text = 'WHM API Token: abc123XYZtoken789';
    const value = 'abc123XYZtoken789';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('εντοπίζει cPanel token σε ini μορφή', () => {
    const text = 'cpanel_token=xyz789ABC';
    const value = 'xyz789ABC';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('εντοπίζει Plesk secret', () => {
    const text = 'Plesk Secret: s3cr3tPleskValue';
    const value = 's3cr3tPleskValue';
    expect(findSecrets(text)).toEqual([
      { kind: 'secret', index: text.indexOf(value), length: value.length },
    ]);
  });

  it('δεν πιάνει απλή αναφορά του cPanel χωρίς token/τιμή', () => {
    const text = 'Είχα πρόβλημα με το cPanel σήμερα, δεν συνδεόμουν.';
    expect(findSecrets(text)).toEqual([]);
  });
});

describe('findSecrets — γενική συμπεριφορά', () => {
  it('κανονικό ελληνικό κείμενο χωρίς μυστικά → κανένα span', () => {
    const text = 'Καλησπέρα, θα ήθελα να ανανεώσω το πακέτο hosting μου.';
    expect(findSecrets(text)).toEqual([]);
  });

  it('χειρίζεται κενό κείμενο', () => {
    expect(findSecrets('')).toEqual([]);
  });

  it('επιστρέφει πολλαπλά spans ταξινομημένα κατά index, με ακριβή θέση το καθένα', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dGVzdHNpZw';
    const token = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const text = `Πρώτα το token ${token}\nμετά το jwt ${jwt}\nκαι τέλος.`;

    const spans = findSecrets(text);

    expect(spans.map((s) => s.index)).toEqual(
      [...spans].map((s) => s.index).sort((a, b) => a - b),
    );
    for (const span of spans) {
      const slice = text.slice(span.index, span.index + span.length);
      expect([token, jwt]).toContain(slice);
    }
  });

  it('το SecretSpan δεν περιέχει ποτέ την τιμή, μόνο kind/index/length', () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const text = `κλειδί: ${secret}`;

    const spans = findSecrets(text);

    expect(JSON.stringify(spans)).not.toContain(secret);
    for (const span of spans) {
      expect(Object.keys(span).sort()).toEqual(['index', 'kind', 'length']);
    }
  });
});
