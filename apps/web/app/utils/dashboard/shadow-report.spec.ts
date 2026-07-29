import { describe, expect, it } from 'vitest';

import {
  buildDecisionPathRows,
  buildDecisionRows,
  formatRangeLabel,
  isShadowModeActive,
} from './shadow-report';

describe('isShadowModeActive', () => {
  it('είναι άγνωστο (true) όταν δεν υπάρχουν ακόμη stats', () => {
    expect(isShadowModeActive(null)).toBe(true);
  });

  it('είναι true όταν υπάρχουν μηνύματα σε shadow mode μέσα στην περίοδο', () => {
    expect(isShadowModeActive({ total: 10, shadow: 10 })).toBe(true);
    expect(isShadowModeActive({ total: 10, shadow: 3 })).toBe(true);
  });

  it('γίνεται false μόνο όταν υπάρχουν μηνύματα στην περίοδο αλλά κανένα σε shadow mode', () => {
    expect(isShadowModeActive({ total: 10, shadow: 0 })).toBe(false);
  });

  it('παραμένει true όταν η περίοδος είναι κενή — δεν υπάρχει στοιχείο να το διαψεύσει', () => {
    expect(isShadowModeActive({ total: 0, shadow: 0 })).toBe(true);
  });
});

describe('buildDecisionRows', () => {
  it('χαρτογραφεί όλα τα totals σε γραμμές με ελληνική ετικέτα', () => {
    const rows = buildDecisionRows({
      CREATE_TICKET: 5,
      APPEND_TO_TICKET: 1,
      NEEDS_REVIEW: 2,
      SKIP: 3,
      FAILED: 0,
      OTHER: 0,
    });

    expect(rows).toHaveLength(6);
    expect(rows.find((row) => row.decision === 'NEEDS_REVIEW')).toMatchObject({
      count: 2,
      label: 'Χρειάζεται έλεγχο',
    });
  });
});

describe('buildDecisionPathRows', () => {
  it('χαρτογραφεί τα τέσσερα μονοπάτια σε γραμμές', () => {
    const rows = buildDecisionPathRows({
      RULE: 6,
      THREAD_MATCH: 1,
      LLM: 4,
      FALLBACK: 1,
    });

    expect(rows).toHaveLength(4);
    expect(rows.find((row) => row.path === 'LLM')).toMatchObject({ count: 4 });
  });
});

describe('formatRangeLabel', () => {
  it('μορφοποιεί το from/to σε τοπική μορφή ημερομηνίας-ώρας', () => {
    const label = formatRangeLabel({
      from: '2026-07-28T00:00:00.000Z',
      to: '2026-07-29T00:00:00.000Z',
    });

    expect(label).toContain('—');
    expect(label.length).toBeGreaterThan(0);
  });
});
