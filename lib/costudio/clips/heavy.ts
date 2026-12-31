/**
 * One heavy job at a time on this Mac: a local picture and a clip need most of the memory, so they wait for each other. Jobs queue
 * in the order they arrive. A job stopped while it waits never runs, and the jobs behind it still do. One lock per process.
 */
import { processShared } from '@/lib/processShared';

interface Lock { tail: Promise<void> }
const lock = processShared('costudio.heavyLock', (): Lock => ({ tail: Promise.resolve() }));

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

/** Runs `run` when no other heavy job runs. Returns undefined when the signal stops it while it waits. */
export async function withHeavyLock<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  const previous = lock.tail;
  let release!: () => void;
  lock.tail = new Promise<void>((resolve) => (release = resolve));
  if (!(await turnOrStop(previous, signal))) {
    // The lock passes on once the job before has finished; this one never runs.
    void previous.then(release);
    return undefined;
  }
  try {
    return await run();
  } finally {
    release();
  }
}
