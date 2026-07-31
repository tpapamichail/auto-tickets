import { Test } from '@nestjs/testing';

import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import type { MessageCounts } from '../persistence/repositories/processed-message.repository';
import { StatsService } from './stats.service';

const EMPTY_COUNTS: MessageCounts = {
  total: 0,
  byStatus: {},
  byDecisionPath: {},
  shadow: 0,
};

describe('StatsService (T42)', () => {
  let service: StatsService;
  let countsSince: jest.Mock;

  beforeEach(async () => {
    countsSince = jest.fn().mockResolvedValue(EMPTY_COUNTS);

    const moduleRef = await Test.createTestingModule({
      providers: [
        StatsService,
        {
          provide: ProcessedMessageRepository,
          useValue: { countsSince },
        },
      ],
    }).compile();

    service = moduleRef.get(StatsService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ζητά τα counts από την αρχή του παραθύρου των ωρών που δόθηκαν', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-29T12:00:00.000Z'));

    await service.generate(6);

    expect(countsSince).toHaveBeenCalledWith(
      new Date('2026-07-29T06:00:00.000Z'),
    );
  });

  it('επιστρέφει τα counts της βάσης, σύνολο και shadow', async () => {
    countsSince.mockResolvedValue({
      total: 5,
      byStatus: { TICKETED: 3, NEEDS_REVIEW: 2 },
      byDecisionPath: { LLM: 4, RULE: 1 },
      shadow: 2,
    } satisfies MessageCounts);

    const stats = await service.generate(24);

    expect(stats.total).toBe(5);
    expect(stats.shadow).toBe(2);
    expect(stats.byStatus.TICKETED).toBe(3);
    expect(stats.byDecisionPath.LLM).toBe(4);
  });

  /**
   * Το UI χτίζει σταθερές κάρτες: ένα κλειδί που λείπει θα εμφανιζόταν ως
   * κενό αντί για μηδέν, δηλαδή «δεν ξέρω» αντί για «κανένα».
   */
  it('συμπληρώνει με μηδενικά κάθε status και κάθε decisionPath που δεν εμφανίστηκε', async () => {
    countsSince.mockResolvedValue({
      total: 1,
      byStatus: { TICKETED: 1 },
      byDecisionPath: { RULE: 1 },
      shadow: 0,
    } satisfies MessageCounts);

    const stats = await service.generate(24);

    expect(stats.byStatus).toEqual({
      CLAIMED: 0,
      CLASSIFIED: 0,
      TICKETED: 1,
      APPENDED: 0,
      SKIPPED: 0,
      NEEDS_REVIEW: 0,
      FAILED: 0,
    });
    expect(stats.byDecisionPath).toEqual({
      RULE: 1,
      LLM: 0,
      THREAD_MATCH: 0,
      FALLBACK: 0,
      // D33 — το μονοπάτι του χειριστή συμπληρώνεται κι αυτό με μηδενικό.
      OPERATOR: 0,
    });
  });

  it('δίνει έγκυρο σχήμα με μηδενικά όταν η βάση είναι κενή', async () => {
    const stats = await service.generate(24);

    expect(stats.total).toBe(0);
    expect(stats.shadow).toBe(0);
    expect(Object.values(stats.byStatus)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(Object.values(stats.byDecisionPath)).toEqual([0, 0, 0, 0, 0]);
  });

  /**
   * Whitelist, όχι αντιγραφή: μια τιμή που γράφτηκε από παλιότερη έκδοση (ή
   * χειροκίνητα στη βάση) δεν επιτρέπεται να διαρρεύσει ως νέο κλειδί στο
   * συμβόλαιο του UI.
   */
  it('αγνοεί κλειδιά που δεν ανήκουν στα enums του συμβολαίου', async () => {
    countsSince.mockResolvedValue({
      total: 2,
      byStatus: { TICKETED: 1, ΑΓΝΩΣΤΟ: 1 },
      byDecisionPath: { MAGIC: 1 },
      shadow: 0,
    } satisfies MessageCounts);

    const stats = await service.generate(24);

    expect(Object.keys(stats.byStatus)).not.toContain('ΑΓΝΩΣΤΟ');
    expect(Object.keys(stats.byDecisionPath)).not.toContain('MAGIC');
    // Το `total` έρχεται από τη Mongo και μετρά **όλες** τις εγγραφές —
    // ακόμη και όσες έχουν status εκτός enum.
    expect(stats.total).toBe(2);
  });
});
