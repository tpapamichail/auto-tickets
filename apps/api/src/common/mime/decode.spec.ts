import { decodeBase64, decodeQuotedPrintable, decodeRfc2047 } from './decode';

describe('decodeBase64', () => {
  it('αποκωδικοποιεί απλό base64', () => {
    const encoded = Buffer.from('hello world').toString('base64');
    expect(Buffer.from(decodeBase64(encoded)).toString('utf8')).toBe(
      'hello world',
    );
  });

  it('αποκωδικοποιεί base64 με γραμμές σπασμένες στα 76 chars (CRLF)', () => {
    const original = 'A'.repeat(120) + 'ΤΕΛΟΣ-bytes-check-🙂';
    const fullEncoded = Buffer.from(original, 'utf8').toString('base64');
    // Σπάει σε γραμμές των 76 chars με CRLF, όπως κάνει το Zoho Mail.
    const wrapped = (fullEncoded.match(/.{1,76}/g) ?? []).join('\r\n');

    const result = Buffer.from(decodeBase64(wrapped)).toString('utf8');

    expect(result).toBe(original);
  });

  it('παράγει το ίδιο μέγεθος (bytes) που περιμένουμε από γνωστό encoded μήκος', () => {
    // 2806 πραγματικά bytes ενός png ↔ 3842 encoded chars (base64 ~4/3 + padding), όπως στο πραγματικό δείγμα.
    const realBytes = Buffer.alloc(2806, 7);
    const encoded = realBytes.toString('base64');

    const decoded = decodeBase64(encoded);

    expect(decoded.length).toBe(2806);
    expect(Buffer.from(decoded).equals(realBytes)).toBe(true);
  });
});

describe('decodeQuotedPrintable', () => {
  it('αποκωδικοποιεί =XX hex escapes', () => {
    // "café" σε UTF-8: c, a, f, 0xC3 0xA9
    const qp = 'caf=C3=A9';
    expect(Buffer.from(decodeQuotedPrintable(qp)).toString('utf8')).toBe(
      'café',
    );
  });

  it('αφαιρεί soft line breaks (=\\r\\n) ενώνοντας τη λογική γραμμή', () => {
    const qp = 'this is a long line that=\r\n continues here';
    expect(Buffer.from(decodeQuotedPrintable(qp)).toString('utf8')).toBe(
      'this is a long line that continues here',
    );
  });

  it('αφαιρεί soft line breaks (=\\n) χωρίς CR', () => {
    // Σωστό quoted-printable: κάθε μη-ASCII byte είναι =XX hex escape,
    // ποτέ raw multi-byte χαρακτήρας — γι' αυτό όλο το κείμενο είναι
    // QP-encoded εδώ, με ένα soft break (`=\n`) μέσα σε ASCII τμήμα.
    const toQp = (s: string) =>
      Buffer.from(s, 'utf8')
        .toString('hex')
        .match(/.{2}/g)!
        .map((h) => `=${h.toUpperCase()}`)
        .join('');
    const qp = `${toQp('μέρος')}=\n${toQp(' πρώτο ')}${toQp('μέρος δεύτερο')}`;

    const text = Buffer.from(decodeQuotedPrintable(qp)).toString('utf8');

    expect(text).toBe('μέρος πρώτο μέρος δεύτερο');
    expect(text).not.toContain('\n');
  });

  it('περνά plain ASCII χαρακτήρες αμετάβλητους', () => {
    expect(
      Buffer.from(decodeQuotedPrintable('hello=20world')).toString('utf8'),
    ).toBe('hello world');
  });
});

describe('decodeRfc2047', () => {
  it('αποκωδικοποιεί =?UTF-8?B?...?= (base64)', () => {
    const word = Buffer.from('φωτογραφία.png', 'utf8').toString('base64');
    expect(decodeRfc2047(`=?UTF-8?B?${word}?=`)).toBe('φωτογραφία.png');
  });

  it('αποκωδικοποιεί =?UTF-8?Q?...?= (quoted-printable, underscore=space)', () => {
    expect(decodeRfc2047('=?UTF-8?Q?me=5Fphoto.jpg?=')).toBe('me_photo.jpg');
  });

  it('επιστρέφει το raw string αμετάβλητο αν δεν ταιριάζει το RFC 2047 pattern', () => {
    expect(decodeRfc2047('plain-filename.pdf')).toBe('plain-filename.pdf');
  });
});
