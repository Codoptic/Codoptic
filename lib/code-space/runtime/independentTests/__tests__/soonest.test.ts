import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSoonest } from '../soonest';

type Call = { signal: AbortSignal; answer: (value: string) => void; fail: (error: Error) => void };

function calls() {
  const made: Call[] = [];
  return { made, call: (signal: AbortSignal) => new Promise<string>((answer, fail) => { made.push({ signal, answer, fail }); }) };
}

describe('soonest', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks once when the answer is quick', async () => {
    const { made, call } = calls();
    const answer = makeSoonest()(call, 100);
    made[0]!.answer('quick');
    expect(await answer).toBe('quick');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(1);
  });

  it('asks again when it is slow, takes the first answer and stops the other', async () => {
    const { made, call } = calls();
    const answer = makeSoonest()(call, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(made).toHaveLength(2);
    made[1]!.answer('second');
    expect(await answer).toBe('second');
    expect(made[0]!.signal.aborted).toBe(true);
  });

  it('a quick failure goes to the caller at once', async () => {
    const { made, call } = calls();
    const answer = makeSoonest()(call, 100);
    made[0]!.fail(new Error('refused'));
    await expect(answer).rejects.toThrow('refused');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(1);
  });

  it('one failure waits for the other; two are a failure', async () => {
    const { made, call } = calls();
    const soonest = makeSoonest();
    const kept = soonest(call, 100);
    await vi.advanceTimersByTimeAsync(100);
    made[0]!.fail(new Error('first'));
    made[1]!.answer('late');
    expect(await kept).toBe('late');
    const lost = soonest(call, 100);
    const seen = expect(lost).rejects.toThrow('fourth');
    await vi.advanceTimersByTimeAsync(100);
    made[2]!.fail(new Error('third'));
    await vi.advanceTimersByTimeAsync(0);
    made[3]!.fail(new Error('fourth'));
    await seen;
  });

  it('keeps to its limit of repeats, and uses the room when there is some', async () => {
    const { made, call } = calls();
    const soonest = makeSoonest(1);
    const one = soonest(call, 100);
    const two = soonest(call, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(made).toHaveLength(3);
    made[2]!.answer('one');
    expect(await one).toBe('one');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(4);
    made[1]!.answer('two');
    expect(await two).toBe('two');
  });

  it('stops both when the run is stopped', async () => {
    const { made, call } = calls();
    const stop = new AbortController();
    const answer = makeSoonest()((signal) => {
      signal.addEventListener('abort', () => made.at(-1)!.fail(new Error('stopped')));
      return call(signal);
    }, 100, stop.signal);
    const seen = expect(answer).rejects.toThrow('stopped');
    stop.abort();
    await seen;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made).toHaveLength(1);
  });
});
