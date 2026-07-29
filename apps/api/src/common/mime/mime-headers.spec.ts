import { parseMimeHeaders, parseHeaderParams } from './mime-headers';

const CRLF = '\r\n';

describe('parseMimeHeaders', () => {
  it('κάνει parse headers σε map με πεζά ονόματα', () => {
    const block = ['From: a@example.com', 'Content-Type: text/plain'].join(
      CRLF,
    );

    expect(parseMimeHeaders(block)).toEqual({
      from: 'a@example.com',
      'content-type': 'text/plain',
    });
  });

  it('διπλώνει folded continuation lines (RFC 822)', () => {
    const block = ['Content-Type: multipart/mixed;', ' boundary="abc123"'].join(
      CRLF,
    );

    expect(parseMimeHeaders(block)['content-type']).toBe(
      'multipart/mixed; boundary="abc123"',
    );
  });

  it('αγνοεί γραμμές χωρίς άνω-κάτω τελεία', () => {
    const block = ['From: a@example.com', 'όχι header γραμμή'].join(CRLF);
    const headers = parseMimeHeaders(block);
    expect(Object.keys(headers)).toEqual(['from']);
  });

  it('επιστρέφει άδειο map για άδειο block', () => {
    expect(parseMimeHeaders('')).toEqual({});
  });
});

describe('parseHeaderParams', () => {
  it('χωρίζει value και params, με value πεζά', () => {
    const result = parseHeaderParams('Multipart/Mixed; boundary="outer-123"');
    expect(result.value).toBe('multipart/mixed');
    expect(result.params).toEqual({ boundary: 'outer-123' });
  });

  it('αφαιρεί τα quotes γύρω από param values', () => {
    const result = parseHeaderParams(
      'attachment; filename="doc with spaces.pdf"',
    );
    expect(result.params.filename).toBe('doc with spaces.pdf');
  });

  it('χειρίζεται params χωρίς quotes', () => {
    const result = parseHeaderParams('text/plain; charset=utf-8');
    expect(result.params.charset).toBe('utf-8');
  });

  it('undefined raw → value κενό και άδεια params', () => {
    expect(parseHeaderParams(undefined)).toEqual({ value: '', params: {} });
  });

  it('χωρίς params → άδειο params object', () => {
    expect(parseHeaderParams('text/plain')).toEqual({
      value: 'text/plain',
      params: {},
    });
  });
});
