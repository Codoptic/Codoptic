import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MID_CHECK_EVERY_MIN, startMidRunWatch, type LookAtRun } from '../run/midRunWatch';

// W1 point 1: while the agent keeps working, the goal's checks run about every 30 minutes, and sooner when several requirements
// changed. They run only when something changed, and they never stop the run. Pretend clock: one minute is one unit.

const MIN = 60_000;

describe('startMidRunWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('checks at about 30 minutes, and not again while nothing changes', async () => {
    let look: LookAtRun = { mark: 'a', shape: 0 };
    const check = vi.fn(async () => undefined);
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => look, check });
    await vi.advanceTimersByTimeAsync(MID_CHECK_EVERY_MIN * MIN + MIN);
    expect(check).toHaveBeenCalledTimes(0); // nothing changed since the start
    look = { mark: 'b', shape: 0 };
    await vi.advanceTimersByTimeAsync(MID_CHECK_EVERY_MIN * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await watch.stop();
  });

  it('checks again once something changes after that check', async () => {
    let look: LookAtRun = { mark: 'a', shape: 0 };
    const check = vi.fn(async () => undefined);
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => look, check });
    look = { mark: 'b', shape: 0 };
    await vi.advanceTimersByTimeAsync(31 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    look = { mark: 'c', shape: 0 };
    await vi.advanceTimersByTimeAsync(31 * MIN);
    expect(check).toHaveBeenCalledTimes(2);
    expect(watch.checks()).toBe(2);
    await watch.stop();
  });

  it('checks after five minutes when two requirements moved, and not for one', async () => {
    const check = vi.fn(async () => undefined);
    let look: LookAtRun = { mark: 'a', shape: 0 };
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => look, check });
    look = { mark: 'b', shape: 1 };
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(check).toHaveBeenCalledTimes(0);
    look = { mark: 'c', shape: 3 };
    await vi.advanceTimersByTimeAsync(6 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await watch.stop();
  });

  it('does not wait for a check to end, and a stop cancels a check that is still going', async () => {
    let cancelled = false;
    const check = vi.fn((signal: AbortSignal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => { cancelled = true; resolve(); })));
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => ({ mark: 'b', shape: 0 }), check });
    await vi.advanceTimersByTimeAsync(31 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await watch.stop();
    expect(cancelled).toBe(true);
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('never breaks the run: a look that fails is skipped and the watch goes on', async () => {
    const check = vi.fn(async () => undefined);
    let fail = true;
    const watch = startMidRunWatch({ unit: MIN, start: { mark: 'a', shape: 0 }, look: async () => { if (fail) throw new Error('disk busy'); return { mark: 'b', shape: 0 }; }, check });
    await vi.advanceTimersByTimeAsync(5 * MIN);
    fail = false;
    await vi.advanceTimersByTimeAsync(31 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    await watch.stop();
  });
});
