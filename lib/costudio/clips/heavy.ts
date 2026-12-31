/**
 * One heavy job at a time on this Mac: a local picture and a clip need most of the memory, so they wait for each other. Jobs queue
 * in the order they arrive. A job stopped while it waits never runs, and the jobs behind it still do. One lock per process, shared
 * by Costudio's clips and stills and by the pictures Tic and Code make on this Mac (lib/media). A job that is already inside the
 * lock, such as a picture made for a still, takes it again without waiting for itself.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { processShared } from '@/lib/processShared';

interface Lock { tail: Promise<void>; queued: number; inside: AsyncLocalStorage<{ held: boolean }> }
const lock = processShared('costudio.heavyLock', (): Lock => ({ tail: Promise.resolve(), queued: 0, inside: new AsyncLocalStorage<{ held: boolean }>() }));

/** Resolves true when `previous` has finished, or false at once when the signal is stopped first. */
function turnOrStop(previous: Promise<void>, signal?: AbortSignal): Promise<boolean> {
  if (!signal) return previous.then(() => true);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onStop = () => resolve(false);
    signal.addEventListener('abort', onStop, { once: true });
    previous.then(() => {
      signal.removeEventListener('abort', onStop);
      resolve(true);
    });
  });
}

/**
 * Runs `run` when no other heavy job runs. Returns undefined when the signal stops it while it waits. `onWait` is called once,
 * at once, when the job has to wait for another heavy job, so the person can be told.
 */
export async function withHeavyLock<T>(run: () => Promise<T>, signal?: AbortSignal, onWait?: () => void): Promise<T | undefined> {
  // Work a finished job left running still carries its mark, so the mark says whether the lock is held now.
  if (lock.inside.getStore()?.held) return run();
  const previous = lock.tail;
  const waits = lock.queued > 0;
  let release!: () => void;
  lock.tail = new Promise<void>((resolve) => (release = resolve));
  lock.queued += 1;
  if (waits) onWait?.();
  if (!(await turnOrStop(previous, signal))) {
    // The lock passes on once the job before has finished; this one never runs.
    lock.queued -= 1;
    void previous.then(release);
    return undefined;
  }
  const mark = { held: true };
  try {
    return await lock.inside.run(mark, run);
  } finally {
    mark.held = false;
    lock.queued -= 1;
    release();
  }
}
