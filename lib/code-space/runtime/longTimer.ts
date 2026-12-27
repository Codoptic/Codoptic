/** A single setTimeout holds at most about 24.8 days; a longer one fires at once. */
const LONGEST_MS = 24 * 24 * 60 * 60_000;
/**
 * The longest a timer sleeps before the wall clock is looked at again. A Mac that sleeps stops the timers, so a timer set for
 * hours fires hours late; checking the clock every so often makes a due action run within this many seconds of waking.
 */
const CHECK_MS = 30_000;

/** Calls `action` once the wall clock has reached `now + ms`, however long that is. Returns the function that cancels it. It never keeps the process alive. */
export function afterLong(ms: number, action: () => void, now: () => number = Date.now): () => void {
  const due = now() + Math.max(0, ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const check = () => {
    if (done) return;
    const left = due - now();
    if (left <= 0) {
      done = true;
      action();
      return;
    }
    timer = setTimeout(check, Math.min(left, CHECK_MS, LONGEST_MS));
    timer.unref?.();
  };
  check();
  return () => {
    done = true;
    clearTimeout(timer);
  };
}

/** AbortSignal.timeout for any length, with the same TimeoutError. */
export function longTimeout(ms: number): AbortSignal {
  if (ms <= LONGEST_MS) return AbortSignal.timeout(Math.max(0, Math.round(ms)));
  const controller = new AbortController();
  afterLong(ms, () => controller.abort(new DOMException('The time limit was reached.', 'TimeoutError')));
  return controller.signal;
}
