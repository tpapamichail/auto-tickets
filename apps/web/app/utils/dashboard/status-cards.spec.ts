import { describe, expect, it } from 'vitest';

import { buildDecisionPathCards, buildStatusCards } from './status-cards';

const STATS_FIXTURE = {
  total: 12,
  byStatus: {
    CLAIMED: 0,
    CLASSIFIED: 0,
    TICKETED: 5,
    APPENDED: 1,
    SKIPPED: 3,
    NEEDS_REVIEW: 2,
    FAILED: 0,
  },
  byDecisionPath: {
    RULE: 6,
    LLM: 4,
    THREAD_MATCH: 1,
    FALLBACK: 1,
    OPERATOR: 0,
  },
  shadow: 12,
};

describe('buildStatusCards', () => {
  it('επιστρέφει άδεια λίστα όταν δεν υπάρχουν ακόμη stats', () => {
    expect(buildStatusCards(null)).toEqual([]);
  });

  it('βάζει το σύνολο πρώτο, χωρίς link — δεν αντιστοιχεί σε ένα status', () => {
    const [total] = buildStatusCards(STATS_FIXTURE);

    expect(total).toMatchObject({ key: 'total', count: 12, to: null });
  });

  it('βάζει TICKETED, SKIPPED και NEEDS_REVIEW με τα σωστά counts και links προς /triage', () => {
    const cards = buildStatusCards(STATS_FIXTURE);
    const byKey = Object.fromEntries(cards.map((card) => [card.key, card]));

    expect(byKey.TICKETED).toMatchObject({ count: 5, to: '/triage?status=TICKETED' });
    expect(byKey.SKIPPED).toMatchObject({ count: 3, to: '/triage?status=SKIPPED' });
    expect(byKey.NEEDS_REVIEW).toMatchObject({
      count: 2,
      to: '/triage?status=NEEDS_REVIEW',
    });
  });

  it('δίνει στο NEEDS_REVIEW ξεχωριστό βάρος — είναι η ουρά του ανθρώπου', () => {
    const cards = buildStatusCards(STATS_FIXTURE);
    const needsReview = cards.find((card) => card.key === 'NEEDS_REVIEW');
    const ticketed = cards.find((card) => card.key === 'TICKETED');

    expect(needsReview?.emphasis).toBe(true);
    expect(ticketed?.emphasis).toBe(false);
  });

  it('δεν δείχνει κάρτα FAILED όταν το count είναι μηδέν', () => {
    const cards = buildStatusCards(STATS_FIXTURE);

    expect(cards.some((card) => card.key === 'FAILED')).toBe(false);
  });

  it('δείχνει κάρτα FAILED όταν υπάρχει τουλάχιστον ένα', () => {
    const cards = buildStatusCards({
      ...STATS_FIXTURE,
      byStatus: { ...STATS_FIXTURE.byStatus, FAILED: 4 },
    });

    expect(cards.find((card) => card.key === 'FAILED')).toMatchObject({
      count: 4,
      to: '/triage?status=FAILED',
    });
  });
});

describe('buildDecisionPathCards', () => {
  it('επιστρέφει άδεια λίστα όταν δεν υπάρχουν ακόμη stats', () => {
    expect(buildDecisionPathCards(null)).toEqual([]);
  });

  it('δείχνει και τα τέσσερα μονοπάτια με τα σωστά counts και links προς /triage', () => {
    const cards = buildDecisionPathCards(STATS_FIXTURE);
    const byKey = Object.fromEntries(cards.map((card) => [card.key, card]));

    expect(byKey.RULE).toMatchObject({ count: 6, to: '/triage?decisionPath=RULE' });
    expect(byKey.LLM).toMatchObject({ count: 4, to: '/triage?decisionPath=LLM' });
    expect(byKey.THREAD_MATCH).toMatchObject({
      count: 1,
      to: '/triage?decisionPath=THREAD_MATCH',
    });
    expect(byKey.FALLBACK).toMatchObject({
      count: 1,
      to: '/triage?decisionPath=FALLBACK',
    });
  });
});
