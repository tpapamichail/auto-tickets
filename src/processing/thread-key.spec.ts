import { threadKeyFromHeaders } from './thread-key';

/**
 * Το Zoho Mail **δεν** επιστρέφει threadId σε κανένα endpoint (επιβεβαιωμένο
 * ζωντανά, 2026-07-28). Το νήμα προκύπτει από τα RFC 5322 headers, όπως σε
 * κάθε mail client: `References` → `In-Reply-To` → `Message-ID`.
 */
describe('threadKeyFromHeaders', () => {
  const FALLBACK = 'zoho-123';

  it('παίρνει το πρώτο References — τη ρίζα του νήματος, όχι το τελευταίο', () => {
    const key = threadKeyFromHeaders(
      { references: '<root@a.com> <second@b.com> <third@c.com>' },
      FALLBACK,
    );

    expect(key).toBe('root@a.com');
  });

  it('πέφτει στο In-Reply-To όταν λείπει το References', () => {
    const key = threadKeyFromHeaders(
      { 'in-reply-to': '<parent@a.com>' },
      FALLBACK,
    );

    expect(key).toBe('parent@a.com');
  });

  it('χρησιμοποιεί το Message-ID όταν το μήνυμα ξεκινά το νήμα', () => {
    const key = threadKeyFromHeaders(
      { 'message-id': '<first@a.com>' },
      FALLBACK,
    );

    expect(key).toBe('first@a.com');
  });

  it('προτιμά το References όταν υπάρχουν και τα τρία', () => {
    const key = threadKeyFromHeaders(
      {
        references: '<root@a.com>',
        'in-reply-to': '<parent@a.com>',
        'message-id': '<self@a.com>',
      },
      FALLBACK,
    );

    expect(key).toBe('root@a.com');
  });

  it('βγάζει τα <> και τα κενά', () => {
    expect(
      threadKeyFromHeaders({ 'message-id': '  <x@y.com>  ' }, FALLBACK),
    ).toBe('x@y.com');
  });

  it('δέχεται Message-ID χωρίς <>', () => {
    expect(threadKeyFromHeaders({ 'message-id': 'bare@y.com' }, FALLBACK)).toBe(
      'bare@y.com',
    );
  });

  it('χωρίς κανέναν header πέφτει στο messageId του Zoho', () => {
    expect(threadKeyFromHeaders({}, FALLBACK)).toBe(FALLBACK);
  });

  it('χωρίς headers καθόλου πέφτει στο messageId του Zoho', () => {
    expect(threadKeyFromHeaders(undefined, FALLBACK)).toBe(FALLBACK);
  });

  it('αγνοεί κενές τιμές αντί να επιστρέψει κενό κλειδί', () => {
    const key = threadKeyFromHeaders(
      { references: '   ', 'in-reply-to': '<parent@a.com>' },
      FALLBACK,
    );

    expect(key).toBe('parent@a.com');
  });

  it('αγνοεί References που έχει μόνο <>', () => {
    expect(threadKeyFromHeaders({ references: '<>' }, FALLBACK)).toBe(FALLBACK);
  });
});
