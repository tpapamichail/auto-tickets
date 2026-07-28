import {
  DEFAULT_BACKOFF_BASE_MS,
  DEFAULT_BACKOFF_MAX_MS,
  backoffDelayMs,
  parseRetryAfterMs,
  sleep,
} from './backoff';

/**
 * ΤΥΧΑΙΟΤΗΤΑ ΣΤΑ TESTS: η γεννήτρια δίνεται πάντα ρητά (`random`), ποτέ
 * `Math.random`. Έτσι κάθε ισχυρισμός για το jitter είναι ντετερμινιστικός
 * και το ίδιο test αποδεικνύει και ότι το jitter όντως εφαρμόζεται
 * (διαφορετικό `random` → διαφορετική καθυστέρηση).
 */
const ZERO = () => 0;
const ALMOST_ONE = () => 0.999_999;

describe('backoffDelayMs', () => {
  it('στην πρώτη επανάληψη περιμένει το μισό base όταν το jitter είναι στο ελάχιστο', () => {
    expect(backoffDelayMs(0, { baseMs: 200, random: ZERO })).toBe(100);
  });

  it('στην πρώτη επανάληψη δεν ξεπερνά ποτέ το base ακόμη κι όταν το jitter είναι στο μέγιστο', () => {
    expect(backoffDelayMs(0, { baseMs: 200, random: ALMOST_ONE })).toBe(200);
  });

  it('διπλασιάζει την καθυστέρηση σε κάθε επόμενη προσπάθεια', () => {
    const delays = [0, 1, 2, 3, 4].map((attempt) =>
      backoffDelayMs(attempt, { baseMs: 200, random: ZERO }),
    );

    expect(delays).toEqual([100, 200, 400, 800, 1600]);
  });

  it('εφαρμόζει jitter: η ίδια προσπάθεια με άλλη τυχαιότητα δίνει άλλη καθυστέρηση', () => {
    const low = backoffDelayMs(3, { baseMs: 200, random: () => 0.1 });
    const high = backoffDelayMs(3, { baseMs: 200, random: () => 0.9 });

    expect(low).not.toBe(high);
    // Equal jitter: πάντα μέσα στο [exp/2, exp] — ποτέ σχεδόν μηδενική αναμονή.
    expect(low).toBeGreaterThanOrEqual(800);
    expect(high).toBeLessThanOrEqual(1600);
  });

  it('δεν ξεπερνά το maxMs όσο κι αν μεγαλώσει ο εκθέτης', () => {
    const delay = backoffDelayMs(20, {
      baseMs: 200,
      maxMs: 5000,
      random: ALMOST_ONE,
    });

    expect(delay).toBe(5000);
  });

  it('αντιμετωπίζει αρνητική ή μη ακέραια προσπάθεια σαν την πρώτη', () => {
    const first = backoffDelayMs(0, { baseMs: 200, random: ZERO });

    expect(backoffDelayMs(-3, { baseMs: 200, random: ZERO })).toBe(first);
    expect(backoffDelayMs(0.4, { baseMs: 200, random: ZERO })).toBe(first);
  });

  it('χωρίς ρυθμίσεις χρησιμοποιεί τα defaults και μένει μέσα στα όρια', () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const delay = backoffDelayMs(attempt);
      const ceiling = Math.min(
        DEFAULT_BACKOFF_MAX_MS,
        DEFAULT_BACKOFF_BASE_MS * 2 ** attempt,
      );

      expect(delay).toBeGreaterThanOrEqual(Math.floor(ceiling / 2));
      expect(delay).toBeLessThanOrEqual(ceiling);
    }
  });
});

describe('parseRetryAfterMs', () => {
  it('μετατρέπει τα δευτερόλεπτα του Retry-After σε χιλιοστά', () => {
    expect(parseRetryAfterMs('2')).toBe(2000);
  });

  it('περιορίζει το Retry-After στο ανώτατο όριο αναμονής', () => {
    expect(parseRetryAfterMs('600', 5000)).toBe(5000);
  });

  it('αγνοεί header που λείπει, δεν είναι αριθμός ή είναι αρνητικός', () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
    expect(parseRetryAfterMs('Wed, 21 Oct 2015 07:28:00 GMT')).toBeNull();
    expect(parseRetryAfterMs('-5')).toBeNull();
  });
});

describe('sleep', () => {
  it('επιστρέφει promise που ολοκληρώνεται μετά την αναμονή', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});
