import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDebouncedWriter } from '../debouncedWriter';

afterEach(() => vi.useRealTimers());

describe('createDebouncedWriter', () => {
  it('writes only the latest value after a quiet period', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => undefined);
    const writer = createDebouncedWriter<string>({ write, delayMs: 400, maxWaitMs: 2000 });
    for (let i = 0; i < 100; i += 1) {
      writer.schedule('s1', `v${i}`);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('s1', 'v99');
  });

  it('forces a write after maxWaitMs during a continuous stream', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => undefined);
    const writer = createDebouncedWriter<number>({ write, delayMs: 400, maxWaitMs: 1000 });
    for (let i = 0; i < 40; i += 1) {
      writer.schedule('s1', i);
      await vi.advanceTimersByTimeAsync(100);
    }
    // 4s of constant updates with a 1s ceiling: several forced writes, far fewer than 40.
    expect(write.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(write.mock.calls.length).toBeLessThan(10);
  });

  it('keeps keys independent and flushAll writes everything pending', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => undefined);
    const writer = createDebouncedWriter<string>({ write });
    writer.schedule('a', '1');
    writer.schedule('b', '2');
    await writer.flush();
    expect(write.mock.calls).toEqual([['a', '1'], ['b', '2']]);
    expect(writer.pendingKeys()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('cancel prevents a deleted record from being resurrected', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => undefined);
    const writer = createDebouncedWriter<string>({ write });
    writer.schedule('a', '1');
    writer.cancel('a');
    await vi.advanceTimersByTimeAsync(5000);
    expect(write).not.toHaveBeenCalled();
  });

  it('reports write errors without throwing', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const writer = createDebouncedWriter<string>({ write: async () => { throw new Error('quota'); }, onError });
    writer.schedule('a', '1');
    await writer.flush('a');
    expect(onError).toHaveBeenCalledWith('a', expect.any(Error));
  });
});
