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
