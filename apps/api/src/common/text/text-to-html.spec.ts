import { textToHtml } from './text-to-html';

describe('textToHtml', () => {
  it('μετατρέπει μία αλλαγή γραμμής σε <br />', () => {
    expect(textToHtml('γραμμή1\nγραμμή2')).toBe('γραμμή1<br />γραμμή2');
  });

  it('μετατρέπει πολλαπλές γραμμές διατηρώντας τη σειρά τους', () => {
    expect(textToHtml('πρώτη\nδεύτερη\nτρίτη')).toBe(
      'πρώτη<br />δεύτερη<br />τρίτη',
    );
  });

  it('διατηρεί τις κενές γραμμές ως διαδοχικά <br />', () => {
    expect(textToHtml('παράγραφος1\n\nπαράγραφος2')).toBe(
      'παράγραφος1<br /><br />παράγραφος2',
    );
  });

  it('μετατρέπει CRLF (\\r\\n) σε ένα <br />, όχι δύο', () => {
    expect(textToHtml('γραμμή1\r\nγραμμή2')).toBe('γραμμή1<br />γραμμή2');
  });

  it('μετατρέπει μοναχικό \\r σε <br />', () => {
    expect(textToHtml('γραμμή1\rγραμμή2')).toBe('γραμμή1<br />γραμμή2');
  });

  it('κάνει escape τα < και > ώστε να μην ερμηνευτούν ως tags', () => {
    expect(textToHtml('a < b > c')).toBe('a &lt; b &gt; c');
  });

  it('κάνει escape το & πριν από οποιοδήποτε άλλο escaping, ώστε να μην διπλασιαστεί', () => {
    // Αν το & γινόταν escape ΜΕΤΑ τα άλλα entities, το "&lt;" θα γινόταν
    // λανθασμένα "&amp;lt;" δύο φορές ή θα σπούσε το ήδη παραχθέν entity.
    // Ελέγχουμε ότι ένα κείμενο με ωμό & παράγει ακριβώς ένα entity.
    expect(textToHtml('Tom & Jerry')).toBe('Tom &amp; Jerry');
  });

  it('κάνει escape διπλά και μονά εισαγωγικά', () => {
    expect(textToHtml(`he said "hi" and 'bye'`)).toBe(
      'he said &quot;hi&quot; and &#39;bye&#39;',
    );
  });

  it('δεν αφήνει επιβιώνον <script> — ολόκληρο το tag γίνεται escaped κείμενο', () => {
    const result = textToHtml('<script>alert(1)</script>');

    expect(result).not.toContain('<script>');
    expect(result).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('συνδυάζει escaping και newlines στη σωστή σειρά', () => {
    expect(textToHtml('a < b\nc > d')).toBe('a &lt; b<br />c &gt; d');
  });

  it('επιστρέφει κενό string για κενό input', () => {
    expect(textToHtml('')).toBe('');
  });

  it('επιστρέφει κενό string για input που περιέχει μόνο whitespace', () => {
    expect(textToHtml('   \n\t  ')).toBe('');
  });
});
