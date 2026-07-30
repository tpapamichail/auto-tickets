import { normalize } from './normalizer';

describe('normalize', () => {
  it('μετατρέπει HTML σε plain text, κόβει quote chain και signature', () => {
    const html =
      '<p>Καλησπέρα, θα ήθελα πληροφορίες για το αυτοκίνητο.</p>' +
      '<p>-- </p><p>Γιάννης Παπαδόπουλος</p>' +
      '<p>On Mon, Jan 1, 2024 at 10:00 AM, Support &lt;s@x.com&gt; wrote:</p>' +
      '<p>&gt; παλιό μήνυμα</p>';

    const result = normalize(html, 5000);

    expect(result.text).toBe(
      'Καλησπέρα, θα ήθελα πληροφορίες για το αυτοκίνητο.',
    );
    expect(result.wasTruncated).toBe(false);
  });

  it('κρατά την αρχή του μηνύματος όταν ξεπερνά το maxChars', () => {
    const longText = 'Α'.repeat(100) + 'ΤΕΛΟΣ';
    const result = normalize(longText, 50);

    expect(result.text).toBe('Α'.repeat(50));
    expect(result.text).not.toContain('ΤΕΛΟΣ');
    expect(result.wasTruncated).toBe(true);
  });

  it('δηλώνει wasTruncated: false όταν το κείμενο χωράει ολόκληρο', () => {
    const result = normalize('Ένα σύντομο μήνυμα.', 5000);

    expect(result.text).toBe('Ένα σύντομο μήνυμα.');
    expect(result.wasTruncated).toBe(false);
  });

  it('δεν καταστρέφει σύντομο μήνυμα λόγω επιθετικού signature stripping', () => {
    const result = normalize('<p>Ok</p><p>-- </p><p>Γιάννης</p>', 5000);

    // Το αποτέλεσμα του signature strip θα ήταν <20 chars, οπότε κρατά τα πάντα.
    expect(result.text).toContain('Ok');
    expect(result.text).toContain('Γιάννης');
  });

  it('επιβιώνουν ελληνικοί τόνοι και π.χ. ΑΦΜ μετά το πλήρες pipeline', () => {
    const html = '<p>Το ΑΦΜ μου είναι π.χ. 123456789, ευχαριστώ πολύ!</p>';
    const result = normalize(html, 5000);

    expect(result.text).toBe(
      'Το ΑΦΜ μου είναι π.χ. 123456789, ευχαριστώ πολύ!',
    );
  });
});

describe('normalize — NFC (Unicode) πρώτο', () => {
  it('επιστρέφει πάντα NFC, ακόμη κι όταν η είσοδος είναι NFD', () => {
    const nfc = 'Καλησπέρα, ευχαριστώ πολύ για την απάντησή σας.'.normalize(
      'NFC',
    );

    const result = normalize(nfc.normalize('NFD'), 5000);

    expect(result.text).toBe(nfc);
    expect(result.text).toBe(result.text.normalize('NFC'));
  });

  it('κόβει το ελληνικό quote marker και όταν έρχεται σε NFD', () => {
    const body = [
      'Καλησπέρα, δεν μπαίνω στο cPanel.',
      '',
      'Στις 1 Ιανουαρίου 2026, ο Support <s@example.com> έγραψε:',
      '> παλιό μήνυμα',
    ].join('\n');

    const result = normalize(body.normalize('NFD'), 5000);

    expect(result.text).toBe('Καλησπέρα, δεν μπαίνω στο cPanel.');
    expect(result.text).not.toContain('παλιό μήνυμα');
  });
});

describe('normalize — συμπίεση log blocks', () => {
  const logLines = Array.from(
    { length: 40 },
    (_line, i) => `    at handler${i} (/var/www/app/index.js:${i}:1)`,
  );

  it('κρατά τις πρώτες γραμμές του log και μετρά τις παραλειπόμενες', () => {
    const result = normalize(
      ['PHP Fatal error: Allowed memory size exhausted', ...logLines].join(
        '\n',
      ),
      6000,
    );

    expect(result.collapsedLogLines).toBeGreaterThan(0);
    expect(result.text).toContain('PHP Fatal error');
    expect(result.text).toContain('γραμμές log/κώδικα παραλείφθηκαν');
    expect(result.text).toContain('at handler0');
    expect(result.text).not.toContain('at handler39');
  });

  it('δηλώνει collapsedLogLines: 0 σε κείμενο χωρίς log block', () => {
    const result = normalize('Καλησπέρα, θέλω μια προσφορά.', 6000);

    expect(result.collapsedLogLines).toBe(0);
  });

  it('συμπιέζει πριν κόψει, ώστε το stack trace να μη φάει το χρήσιμο κείμενο', () => {
    const body = [...logLines, '', 'Η χρήσιμη πληροφορία είναι εδώ.'].join(
      '\n',
    );

    const result = normalize(body, 500);

    expect(result.text).toContain('Η χρήσιμη πληροφορία είναι εδώ.');
  });
});
