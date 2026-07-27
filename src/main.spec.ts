import { SHUTDOWN_SIGNALS, armShutdownWatchdog } from './main';

describe('armShutdownWatchdog', () => {
  let disarm: (() => void) | undefined;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    disarm?.();
    disarm = undefined;
    jest.useRealTimers();
  });

  it('δεν τερματίζει τίποτα όσο δεν έχει έρθει σήμα τερματισμού', () => {
    const onTimeout = jest.fn();
    disarm = armShutdownWatchdog(1_000, onTimeout);

    jest.advanceTimersByTime(60_000);

    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('μετά από SIGTERM τερματίζει βίαια αν το graceful shutdown δεν προλάβει', () => {
    const onTimeout = jest.fn();
    disarm = armShutdownWatchdog(1_000, onTimeout);

    process.emit('SIGTERM');
    jest.advanceTimersByTime(999);
    expect(onTimeout).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith('SIGTERM');
  });

  it('καλύπτει και το SIGINT, όχι μόνο το SIGTERM', () => {
    const onTimeout = jest.fn();
    disarm = armShutdownWatchdog(500, onTimeout);

    process.emit('SIGINT');
    jest.advanceTimersByTime(500);

    expect(onTimeout).toHaveBeenCalledWith('SIGINT');
  });

  it('το χρονόμετρο δεν κρατά μόνο του ζωντανή τη διεργασία (unref)', () => {
    const unref = jest.fn().mockReturnThis();
    const setTimeoutSpy = jest
      .spyOn(global, 'setTimeout')
      .mockReturnValue({ unref } as unknown as NodeJS.Timeout);

    disarm = armShutdownWatchdog(1_000, jest.fn());
    process.emit('SIGTERM');

    expect(setTimeoutSpy).toHaveBeenCalled();
    expect(unref).toHaveBeenCalled();

    setTimeoutSpy.mockRestore();
  });

  it('το disarm ξηλώνει τους listeners ώστε να μη συσσωρεύονται', () => {
    const onTimeout = jest.fn();
    const before = process.listenerCount('SIGTERM');

    const stop = armShutdownWatchdog(1_000, onTimeout);
    expect(process.listenerCount('SIGTERM')).toBe(before + 1);

    stop();
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  it('οπλίζεται για όλα τα δηλωμένα σήματα τερματισμού', () => {
    expect(SHUTDOWN_SIGNALS).toContain('SIGTERM');
    expect(SHUTDOWN_SIGNALS).toContain('SIGINT');
  });
});
