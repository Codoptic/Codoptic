/**
 * Asks once more when an answer is long in coming, and takes whichever comes first.
 *
 * 28 December 2026: an answer of the independent check took about 5 s, but one in ten waited 60 to 268 s in the provider's queue for
 * thirty words, and every check ended by waiting for those: 431 s and 480 s where the rest was done in about two minutes.
 */

/** Most second askings at once. When every answer is slow the provider is busy, and asking everything twice would make it slower. */
const MOST_AT_ONCE = 4;

export interface Soonest {
  <T>(call: (signal: AbortSignal) => Promise<T>, afterMs: number, signal?: AbortSignal): Promise<T>;
}

export function makeSoonest(most = MOST_AT_ONCE): Soonest {
  let repeats = 0;
  return (call, afterMs, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return void reject(signal.reason);
    const over = new AbortController();
    const either = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
    let waiting = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(timer);
      over.abort();
    };
    const start = async (repeat: boolean) => {
      waiting += 1;
      if (repeat) repeats += 1;
      try {
        const answer = await call(either);
        resolve(answer);
        end();
      } catch (error) {
        // While the other one is still out, it may yet answer. Failed before it was slow, it is for the caller to try again.
        if (waiting === 1) {
          reject(error);
          end();
        }
      } finally {
        waiting -= 1;
        if (repeat) repeats -= 1;
      }
    };
    const again = () => {
      if (repeats < most) void start(true);
      // No room now: a little later there may be.
      else timer = setTimeout(again, 1_000);
    };
    timer = setTimeout(again, afterMs);
    void start(false);
  });
}

export const soonest = makeSoonest();
