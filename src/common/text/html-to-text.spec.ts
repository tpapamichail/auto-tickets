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
});
