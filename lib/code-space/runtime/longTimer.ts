/** A single setTimeout holds at most about 24.8 days; a longer one fires at once. */
const LONGEST_MS = 24 * 24 * 60 * 60_000;

/** Calls `action` after `ms`, however long that is. Returns the function that cancels it. It never keeps the process alive. */
export function afterLong(ms: number, action: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wait = (left: number) => {
    timer = setTimeout(() => (left > LONGEST_MS ? wait(left - LONGEST_MS) : action()), Math.min(Math.max(left, 0), LONGEST_MS));
    timer.unref?.();
  };
  wait(ms);
  return () => clearTimeout(timer);
}

/** AbortSignal.timeout for any length, with the same TimeoutError. */
export function longTimeout(ms: number): AbortSignal {
  if (ms <= LONGEST_MS) return AbortSignal.timeout(Math.max(0, Math.round(ms)));
  const controller = new AbortController();
  afterLong(ms, () => controller.abort(new DOMException('The time limit was reached.', 'TimeoutError')));
  return controller.signal;
}
