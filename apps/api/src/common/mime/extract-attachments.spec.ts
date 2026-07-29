import { extractAttachments } from './extract-attachments';

const CRLF = '\r\n';

/** base64, σπασμένο σε γραμμές των 76 chars με CRLF — όπως το πραγματικό Zoho Mail. */
function wrapBase64(buf: Buffer): string {
  return (buf.toString('base64').match(/.{1,76}/g) ?? []).join(CRLF);
}

describe('extractAttachments', () => {
  it('nested multipart 3 επιπέδων: mixed > related > alternative + inline + 2 attachments', () => {
    // Αναπαράγει τη δομή του πραγματικού δείγματος (μεγέθη μικρότερα, δικής μας κατασκευής).
    const plainBody = 'Γεια σου!';
    const htmlBody = '<p>Γεια <img src="cid:ii_inline1"></p>';
    const inlinePng = Buffer.from('inline-png-bytes-001', 'utf8');
    const attachPng = Buffer.from('attach-png-bytes-002', 'utf8');
    const attachJpg = Buffer.from('attach-jpg-bytes-003', 'utf8');

    const alternative = [
      '--alt',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(plainBody, 'utf8')),
      '--alt',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(htmlBody, 'utf8')),
      '--alt--',
    ].join(CRLF);

    const related = [
      '--rel',
      'Content-Type: multipart/alternative; boundary="alt"',
      '',
      alternative,
      '--rel',
      'Content-Type: image/png',
      'Content-Disposition: inline; filename="image.png"',
      'Content-ID: <ii_inline1>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(inlinePng),
      '--rel--',
    ].join(CRLF);

    const mixed = [
      'From: a@example.com',
      'Content-Type: multipart/mixed; boundary="mix"',
      '',
      '--mix',
      'Content-Type: multipart/related; boundary="rel"',
      '',
      related,
      '--mix',
      'Content-Type: image/png; name="logo.png"',
      'Content-Disposition: attachment; filename="logo.png"',
      'Content-ID: <f_attach1>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(attachPng),
      '--mix',
      'Content-Type: image/jpeg; name="photo.jpg"',
      'Content-Disposition: attachment; filename="photo.jpg"',
      'Content-ID: <f_attach2>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(attachJpg),
      '--mix--',
    ].join(CRLF);

    const result = extractAttachments(mixed);

    expect(result.skipped).toEqual([]);
    expect(result.parts).toHaveLength(3);

    const [inline, logo, photo] = result.parts;

    expect(inline.disposition).toBe('inline');
    expect(inline.filename).toBe('image.png');
    expect(inline.contentId).toBe('ii_inline1');
    expect(Buffer.from(inline.bytes).toString('utf8')).toBe(
      'inline-png-bytes-001',
    );

    expect(logo.disposition).toBe('attachment');
    expect(logo.filename).toBe('logo.png');
    expect(Buffer.from(logo.bytes).toString('utf8')).toBe(
      'attach-png-bytes-002',
    );

    expect(photo.disposition).toBe('attachment');
    expect(photo.filename).toBe('photo.jpg');
    expect(Buffer.from(photo.bytes).toString('utf8')).toBe(
      'attach-jpg-bytes-003',
    );
  });

  it('διακρίνει inline από attachment παρόλο που ΚΑΙ τα δύο έχουν Content-ID', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: image/png',
      'Content-Disposition: inline; filename="inline.png"',
      'Content-ID: <cid1>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('inline-data')),
      '--b',
      'Content-Type: image/png',
      'Content-Disposition: attachment; filename="attached.png"',
      'Content-ID: <cid2>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('attached-data')),
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toHaveLength(2);
    expect(result.parts[0].disposition).toBe('inline');
    expect(result.parts[0].contentId).toBe('cid1');
    expect(result.parts[1].disposition).toBe('attachment');
    expect(result.parts[1].contentId).toBe('cid2');
  });

  it('αποκωδικοποιεί base64 με γραμμές σπασμένες στα 76 chars', () => {
    const original = Buffer.alloc(300, 65); // 300 bytes 'A' → πάνω από μία γραμμή 76 chars
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: application/octet-stream',
      'Content-Disposition: attachment; filename="big.bin"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(original),
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toHaveLength(1);
    expect(Buffer.from(result.parts[0].bytes).equals(original)).toBe(true);
  });

  it('αποκωδικοποιεί quoted-printable με soft line breaks', () => {
    const qp = 'hello=20world=\r\nsecond-line';
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      'Content-Disposition: attachment; filename="notes.txt"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      qp,
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toHaveLength(1);
    expect(Buffer.from(result.parts[0].bytes).toString('utf8')).toBe(
      'hello worldsecond-line',
    );
  });

  it('part χωρίς filename παίρνει σταθερό fallback όνομα, ποτέ κενό', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: image/png',
      'Content-Disposition: attachment',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('no-name-data')),
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toHaveLength(1);
    expect(result.parts[0].filename).toBeTruthy();
    expect(result.parts[0].filename).toMatch(/\.png$/);
  });

  it('άγνωστο content-transfer-encoding → part παραλείπεται, όχι exception', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="doc.pdf"',
      'Content-Transfer-Encoding: x-unknown-encoding',
      '',
      'κάποιο περιεχόμενο',
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({
      reason: 'unknown-encoding',
      contentType: 'application/pdf',
      filename: 'doc.pdf',
      transferEncoding: 'x-unknown-encoding',
    });
  });

  it('κομμένο MIME (χωρίς closing boundary) δεν πετάει exception, ανακτά ό,τι βρέθηκε', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="cut"',
      '',
      '--cut',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="doc.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('partial content that got cut off')),
    ].join(CRLF);

    expect(() => extractAttachments(raw)).not.toThrow();

    const result = extractAttachments(raw);
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0].filename).toBe('doc.pdf');
    expect(Buffer.from(result.parts[0].bytes).toString('utf8')).toBe(
      'partial content that got cut off',
    );
  });

  it('το text/plain και text/html του κύριου σώματος ΔΕΝ επιστρέφονται', () => {
    const raw = [
      'Content-Type: multipart/alternative; boundary="alt"',
      '',
      '--alt',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'plain body',
      '--alt',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>html body</p>',
      '--alt--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it('αποκωδικοποιεί RFC 2047 filenames', () => {
    const encodedName = `=?UTF-8?B?${Buffer.from('φωτο.png', 'utf8').toString('base64')}?=`;
    const raw = [
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: image/png',
      `Content-Disposition: attachment; filename="${encodedName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('data')),
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts[0].filename).toBe('φωτο.png');
  });

  it('αγνοεί το κυρίως σώμα όταν φέρει Content-Disposition: inline χωρίς filename', () => {
    // Πολλοί mail clients σημαίνουν τα ίδια τα text parts ως `inline`. Χωρίς
    // filename δεν είναι συνημμένα — είναι το σώμα του μηνύματος, και δεν
    // επιτρέπεται να ανέβουν ως αρχεία στο ticket.
    const raw = [
      'Content-Type: multipart/alternative; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Disposition: inline',
      '',
      'Το σώμα του μηνύματος.',
      '--b',
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Disposition: inline',
      '',
      '<div>Το σώμα του μηνύματος.</div>',
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it('κρατά inline εικόνα χωρίς filename — δεν είναι κείμενο, είναι περιεχόμενο', () => {
    const raw = [
      'Content-Type: multipart/related; boundary="b"',
      '',
      '--b',
      'Content-Type: image/png',
      'Content-Disposition: inline',
      'Content-ID: <ii_abc123>',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from('png-bytes')),
      '--b--',
    ].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toHaveLength(1);
    expect(result.parts[0].disposition).toBe('inline');
    expect(result.parts[0].contentId).toBe('ii_abc123');
  });

  it('μήνυμα χωρίς κανένα attachment/inline επιστρέφει άδεια parts/skipped', () => {
    const raw = ['Content-Type: text/plain', '', 'Απλό κείμενο.'].join(CRLF);

    const result = extractAttachments(raw);

    expect(result.parts).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});
