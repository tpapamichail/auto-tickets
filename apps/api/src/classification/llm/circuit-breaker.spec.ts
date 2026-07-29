import { CircuitBreaker } from './circuit-breaker';

/**
 * Ο χρόνος δίνεται ως **injectable clock** και όχι με `jest.useFakeTimers()`:
 * ο breaker δεν προγραμματίζει ποτέ timers, μόνο συγκρίνει χρονοσφραγίδες.
 * Ένα καθαρό `() => number` κάνει τα tests ντετερμινιστικά χωρίς να πειράζει
 * καθόλου το global timer environment.
 */
function fakeClock(start = 1_000): {
  now: () => number;
  advance: (ms: number) => void;
} {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function createLogger(): { warn: jest.Mock; log: jest.Mock } {
  return { warn: jest.fn(), log: jest.fn() };
}

interface BreakerFixture {
  breaker: CircuitBreaker;
  advance: (ms: number) => void;
  logger: { warn: jest.Mock; log: jest.Mock };
}

function createBreaker(
  overrides: {
    failures?: number | undefined;
    cooldownMs?: number | undefined;
  } = {},
): BreakerFixture {
  const clock = fakeClock();
  const logger = createLogger();
  const breaker = new CircuitBreaker({
    failureThreshold: () => ('failures' in overrides ? overrides.failures : 5),
    cooldownMs: () =>
      'cooldownMs' in overrides ? overrides.cooldownMs : 600_000,
    now: clock.now,
    logger,
  });

  return { breaker, advance: clock.advance, logger };
}

function fail(breaker: CircuitBreaker, times: number): void {
  for (let i = 0; i < times; i += 1) {
    breaker.recordFailure();
  }
}

describe('CircuitBreaker', () => {
  it('είναι κλειστό όσο δεν έχει καταγραφεί καμία αποτυχία', () => {
    const { breaker } = createBreaker();

    expect(breaker.isOpen()).toBe(false);
  });

  it('παραμένει κλειστό με λιγότερες αποτυχίες από το κατώφλι', () => {
    const { breaker } = createBreaker({ failures: 5 });

    fail(breaker, 4);

    expect(breaker.isOpen()).toBe(false);
  });

  it('ανοίγει μόλις οι συνεχόμενες αποτυχίες φτάσουν το κατώφλι', () => {
    const { breaker } = createBreaker({ failures: 5 });

    fail(breaker, 5);

    expect(breaker.isOpen()).toBe(true);
  });

  it('μία επιτυχία στη μέση μηδενίζει τον μετρητή αποτυχιών', () => {
    const { breaker } = createBreaker({ failures: 5 });

    fail(breaker, 4);
    breaker.recordSuccess();
    fail(breaker, 4);

    expect(breaker.isOpen()).toBe(false);
  });

  it('παραμένει ανοιχτό όσο δεν έχει περάσει το cooldown', () => {
    const { breaker, advance } = createBreaker({
      failures: 2,
      cooldownMs: 1_000,
    });

    fail(breaker, 2);
    advance(999);

    expect(breaker.isOpen()).toBe(true);
  });

  it('κλείνει μόλις περάσει το cooldown', () => {
    const { breaker, advance } = createBreaker({
      failures: 2,
      cooldownMs: 1_000,
    });

    fail(breaker, 2);
    advance(1_000);

    expect(breaker.isOpen()).toBe(false);
  });

  it('μία μόνο αποτυχία μετά το cooldown το ξανανοίγει, χωρίς νέο πλήρη κύκλο', () => {
    const { breaker, advance } = createBreaker({
      failures: 2,
      cooldownMs: 1_000,
    });

    fail(breaker, 2);
    advance(1_000);
    expect(breaker.isOpen()).toBe(false);

    breaker.recordFailure();

    expect(breaker.isOpen()).toBe(true);
  });

  it('επιτυχία μετά το cooldown επαναφέρει πλήρως τον μετρητή', () => {
    const { breaker, advance } = createBreaker({
      failures: 2,
      cooldownMs: 1_000,
    });

    fail(breaker, 2);
    advance(1_000);
    breaker.isOpen();
    breaker.recordSuccess();
    breaker.recordFailure();

    expect(breaker.isOpen()).toBe(false);
  });

  it('λογγάρει warn στο άνοιγμα και info στο κλείσιμο, μία φορά ανά μετάβαση', () => {
    const { breaker, advance, logger } = createBreaker({
      failures: 2,
      cooldownMs: 1_000,
    });

    fail(breaker, 2);
    breaker.isOpen();
    breaker.isOpen();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.log).not.toHaveBeenCalled();

    advance(1_000);
    breaker.isOpen();
    breaker.isOpen();

    expect(logger.log).toHaveBeenCalledTimes(1);
  });

  it('το reset το επαναφέρει σε κλειστό με μηδενικό μετρητή', () => {
    const { breaker } = createBreaker({ failures: 2 });

    fail(breaker, 2);
    breaker.reset();

    expect(breaker.isOpen()).toBe(false);

    breaker.recordFailure();
    expect(breaker.isOpen()).toBe(false);
  });

  it('δεν ανοίγει ποτέ όταν το κατώφλι δεν είναι έγκυρος αριθμός', () => {
    const { breaker } = createBreaker({ failures: undefined });

    fail(breaker, 50);

    expect(breaker.isOpen()).toBe(false);
  });

  it('κλείνει αμέσως όταν το cooldown δεν είναι έγκυρος αριθμός', () => {
    const { breaker } = createBreaker({ failures: 2, cooldownMs: undefined });

    fail(breaker, 2);

    expect(breaker.isOpen()).toBe(false);
  });
});
