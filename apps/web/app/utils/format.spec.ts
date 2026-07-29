import { describe, expect, it } from 'vitest';

import {
  EMPTY_VALUE,
  formatDateTime,
  formatJson,
  formatLatency,
  formatPercent,
} from './format';

describe('formatDateTime', () => {
  it('δείχνει την ώρα του χειριστή, όχι UTC — το ISO του API είναι πάντα Z', () => {
    // Χτίζεται σε **τοπική** ώρα και στέλνεται ως ISO: ό,τι ζώνη κι αν τρέχει
    // το test, η σωστή απάντηση είναι η ίδια τοπική ώρα.
    const local = new Date(2026, 6, 29, 14, 5).toISOString();

    const formatted = formatDateTime(local);

    expect(formatted).toContain('29');
    expect(formatted).toContain('07');
    expect(formatted).toContain('2026');
    expect(formatted).toContain('14:05');
  });

  it('δεν εφευρίσκει ημερομηνία όταν δεν υπάρχει', () => {
    expect(formatDateTime(null)).toBe(EMPTY_VALUE);
    expect(formatDateTime(undefined)).toBe(EMPTY_VALUE);
    expect(formatDateTime('')).toBe(EMPTY_VALUE);
  });

  it('δείχνει αυτούσια μια τιμή που δεν είναι ημερομηνία αντί για "Invalid Date"', () => {
    expect(formatDateTime('όχι ημερομηνία')).toBe('όχι ημερομηνία');
  });
});

describe('formatPercent', () => {
  it('γράφει την εμπιστοσύνη ως ποσοστό — το 0.87 δεν διαβάζεται με τη μία', () => {
    expect(formatPercent(0.87)).toBe('87%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(0)).toBe('0%');
  });

  it('κρατά ένα δεκαδικό όταν η στρογγυλοποίηση θα έκρυβε τη διαφορά', () => {
    expect(formatPercent(0.755)).toBe('75,5%');
  });

  it('δεν δείχνει τίποτα όταν δεν υπάρχει τιμή', () => {
    expect(formatPercent(null)).toBe(EMPTY_VALUE);
    expect(formatPercent(undefined)).toBe(EMPTY_VALUE);
  });
});

describe('formatLatency', () => {
  it('κάτω από ένα δευτερόλεπτο μένει σε ms', () => {
    expect(formatLatency(850)).toBe('850 ms');
  });

  it('πάνω από ένα δευτερόλεπτο γίνεται δευτερόλεπτα με ένα δεκαδικό', () => {
    expect(formatLatency(2450)).toBe('2,5 s');
  });

  it('δεν δείχνει τίποτα χωρίς μέτρηση', () => {
    expect(formatLatency(null)).toBe(EMPTY_VALUE);
  });
});

describe('formatJson', () => {
  it('μορφοποιεί το structured output ώστε να διαβάζεται', () => {
    expect(formatJson({ category: 'hosting' })).toBe(
      '{\n  "category": "hosting"\n}',
    );
  });

  it('δείχνει αυτούσιο ό,τι δεν είναι σειριοποιήσιμο αντί να σκάσει', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(formatJson(circular)).toContain('[object Object]');
  });

  it('κενή τιμή δεν γίνεται "null" στην οθόνη', () => {
    expect(formatJson(null)).toBe('');
    expect(formatJson(undefined)).toBe('');
  });
});
