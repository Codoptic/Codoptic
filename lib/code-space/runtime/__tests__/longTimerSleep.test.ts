import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterLong } from '../longTimer';

// A Mac that sleeps does not advance the timers' clock, so a timer set for 8 hours fires hours late.
// The wall clock is what counts: a timer that is due must fire within about 30 seconds of noticing it.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('afterLong after the machine slept', () => {
  it('fires within 30 seconds once the wall clock has passed the due time', () => {
    const fired = vi.fn();
    afterLong(8 * 3_600_000, fired);
    // The Mac sleeps: the wall clock jumps eight hours while the timers do not run.
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    vi.advanceTimersByTime(30_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('does not fire before its due time on the wall clock', () => {
    const fired = vi.fn();
    afterLong(60_000, fired);
    vi.advanceTimersByTime(30_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('fires once, and a cancelled timer never fires', () => {
    const fired = vi.fn();
    const cancel = afterLong(60_000, fired);
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(120_000);
    vi.advanceTimersByTime(120_000);
    expect(fired).toHaveBeenCalledTimes(1);
    const other = vi.fn();
    const stopped = afterLong(60_000, other);
    stopped();
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(120_000);
    expect(other).not.toHaveBeenCalled();
  });
});
