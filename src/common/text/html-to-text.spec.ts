import { htmlToText } from './html-to-text';

describe('htmlToText', () => {
  it('αφαιρεί html tags διατηρώντας το κείμενο', () => {
    expect(htmlToText('<div>Γεια <b>σου</b> κόσμε</div>')).toBe(
      'Γεια σου κόσμε',
    );
  });

  it('μετατρέπει <br> σε newline', () => {
    expect(htmlToText('γραμμή1<br>γραμμή2<br/>γραμμή3<br />γραμμή4')).toBe(
      'γραμμή1\nγραμμή2\nγραμμή3\nγραμμή4',
    );
  });

  it('μετατρέπει <p> σε παράγραφο με newlines', () => {
    expect(htmlToText('<p>πρώτη παράγραφος</p><p>δεύτερη παράγραφος</p>')).toBe(
      'πρώτη παράγραφος\n\nδεύτερη παράγραφος',
    );
  });

  it('κάνει decode HTML entities', () => {
    expect(
      htmlToText(
        'Tom &amp; Jerry &lt;a&gt; &quot;test&quot; &#39;x&#39;&nbsp;y',
      ),
    ).toBe('Tom & Jerry <a> "test" \'x\' y');
  });

  it('συμπυκνώνει περισσότερα από 2 συνεχόμενα newlines σε 2', () => {
    expect(htmlToText('<p>a</p><br><br><br><p>b</p>')).toBe('a\n\nb');
  });

  it('αφαιρεί εντελώς το περιεχόμενο <script> και <style>', () => {
    expect(
      htmlToText(
        '<style>.a{color:red}</style><p>κείμενο</p><script>alert(1)</script>',
      ),
    ).toBe('κείμενο');
  });

  it('περνά το plain text σχεδόν αυτούσιο όταν δεν υπάρχουν tags', () => {
    expect(htmlToText('Απλό κείμενο χωρίς html tags.')).toBe(
      'Απλό κείμενο χωρίς html tags.',
    );
  });

  it('διατηρεί ελληνικούς τόνους και π.χ. το ΑΦΜ μετά το html-to-text', () => {
    const html = '<p>Το ΑΦΜ μου είναι π.χ. 123456789. Ευχαριστώ πολύ!</p>';
    expect(htmlToText(html)).toBe(
      'Το ΑΦΜ μου είναι π.χ. 123456789. Ευχαριστώ πολύ!',
    );
  });

  describe('<img>', () => {
    it('αφήνει ίχνος με το alt όταν υπάρχει χρήσιμο alt', () => {
      expect(htmlToText('<img src="cid:123" alt="screenshot σφάλματος">')).toBe(
        '[εικόνα: screenshot σφάλματος]',
      );
    });

    it('αφήνει σκέτο [εικόνα] όταν δεν υπάρχει alt', () => {
      expect(htmlToText('<img src="cid:123">')).toBe('[εικόνα]');
    });

    it('αφήνει σκέτο [εικόνα] όταν το alt είναι κενό ή μόνο κενά', () => {
      expect(htmlToText('<img src="x" alt="">')).toBe('[εικόνα]');
      expect(htmlToText('<img src="x" alt="   ">')).toBe('[εικόνα]');
    });

    it('αφήνει σκέτο [εικόνα] όταν το alt είναι γενόσημο filename', () => {
      expect(htmlToText('<img src="x" alt="image001.png">')).toBe('[εικόνα]');
      expect(htmlToText('<img src="x" alt="image.png">')).toBe('[εικόνα]');
    });

    it('δουλεύει και για self-closing και για μη self-closing μορφή', () => {
      expect(htmlToText('<img src="x" alt="foo" />')).toBe('[εικόνα: foo]');
      expect(htmlToText('<img src="x" alt="foo">')).toBe('[εικόνα: foo]');
    });

    it('χειρίζεται πολλαπλά <img> στο ίδιο κείμενο', () => {
      expect(htmlToText('<img alt="πρώτη">κείμενο<img alt="δεύτερη">')).toBe(
        '[εικόνα: πρώτη]κείμενο[εικόνα: δεύτερη]',
      );
    });

    it('δεν χαλάει τις αλλαγές γραμμής γύρω από ένα <img> μέσα σε παράγραφο', () => {
      expect(htmlToText('<p>δείτε <img src="x" alt="οθόνη"> εδώ</p>')).toBe(
        'δείτε [εικόνα: οθόνη] εδώ',
      );
    });

    it('κάνει decode τα HTML entities μέσα στο alt', () => {
      expect(htmlToText('<img src="x" alt="Tom &amp; Jerry">')).toBe(
        '[εικόνα: Tom & Jerry]',
      );
    });

    it('κόβει υπερβολικά μεγάλο alt σε λογικό μήκος', () => {
      const longAlt = 'a'.repeat(200);
      const result = htmlToText(`<img src="x" alt="${longAlt}">`);
      expect(result.startsWith('[εικόνα: ')).toBe(true);
      expect(result.endsWith(']')).toBe(true);
      expect(result.length).toBeLessThan(120);
    });

    it('αφαιρεί newlines και control chars μέσα στο alt', () => {
      expect(htmlToText('<img src="x" alt="γραμμή1\nγραμμή2\tμετά">')).toBe(
        '[εικόνα: γραμμή1 γραμμή2 μετά]',
      );
    });

    it('δεν αφήνει το alt να σπάσει τη μορφή του placeholder με ]', () => {
      const result = htmlToText(
        '<img src="x" alt="κακόβουλο] [εικόνα: fake]">',
      );
      // Το ] έχει αφαιρεθεί από το alt, άρα υπάρχει ακριβώς ένα ζευγάρι [εικόνα: ... ].
      expect(result.match(/\[εικόνα/g)?.length).toBe(1);
      expect(result.endsWith(']')).toBe(true);
      expect(result).not.toContain(']]');
    });
  });
});
