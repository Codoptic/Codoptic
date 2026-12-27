import { processShared } from '@/lib/processShared';

/** How often the clock is looked at, and the gap between two looks that means the computer slept. */
const LOOK_MS = 20_000;
const SLEPT_MS = 2 * 60_000;

const naps = processShared('macSleep.naps', () => ({ list: [] as Array<{ from: number; to: number }>, last: 0, timer: undefined as ReturnType<typeof setInterval> | undefined }));

/** One look at the clock. Timers stand still while the computer sleeps, so a long gap since the last look is time asleep. */
export function lookAtClock(now = Date.now()): void {
  if (naps.last && now - naps.last > SLEPT_MS) {
    naps.list.push({ from: naps.last, to: now });
    if (naps.list.length > 2_000) naps.list.shift();
  }
  naps.last = now;
}

/** Starts watching, once for the server. */
export function watchForSleep(): void {
  if (naps.timer) return;
  lookAtClock();
  naps.timer = setInterval(() => lookAtClock(), LOOK_MS);
  naps.timer.unref?.();
}

/** Milliseconds between the two times in which this computer slept: nothing worked then, so a run's working time leaves them out. */
export function sleptBetween(from: number, to: number): number {
  // Just awake, and the watcher has not looked yet.
  if (naps.timer && Date.now() - naps.last > SLEPT_MS) lookAtClock();
  return naps.list.reduce((sum, nap) => sum + Math.max(0, Math.min(to, nap.to) - Math.max(from, nap.from)), 0);
}

/** Test code only. */
export function forgetSleep(): void {
  clearInterval(naps.timer);
  Object.assign(naps, { list: [], last: 0, timer: undefined });
}
