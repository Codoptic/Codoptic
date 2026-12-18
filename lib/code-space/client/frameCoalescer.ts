/**
 * Coalesces rapid string deltas (LLM tokens) into one flush per animation frame, so a long stream
 * does one state update per frame instead of one per token. Background tabs pause
 * requestAnimationFrame, so a timer races it and the stream never stalls while hidden.
 */
export interface FrameScheduler {
  schedule: (callback: () => void) => () => void;
}

export const BACKGROUND_FLUSH_MS = 100;

export function createBrowserFrameScheduler(): FrameScheduler {
  return {
    schedule(callback) {
      let done = false;
      let raf: number | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const run = () => {
        if (done) return;
        done = true;
        if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        if (timer !== null) clearTimeout(timer);
        callback();
      };
      if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(run);
      timer = setTimeout(run, raf === null ? 16 : BACKGROUND_FLUSH_MS);
      return () => {
        done = true;
        if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        if (timer !== null) clearTimeout(timer);
      };
    },
  };
}

export interface DeltaCoalescer {
  push: (delta: string) => void;
  /** Flush now (call before any event that must be ordered after pending text, and on run end). */
  flush: () => void;
  /** Drop pending text without flushing. */
  dispose: () => void;
  readonly pending: boolean;
}

export function createDeltaCoalescer(
  onFlush: (text: string) => void,
  scheduler: FrameScheduler = createBrowserFrameScheduler(),
): DeltaCoalescer {
  let buffer = '';
  let cancel: (() => void) | null = null;
  const flush = () => {
    if (cancel) {
      cancel();
      cancel = null;
    }
    if (!buffer) return;
    const text = buffer;
    buffer = '';
    onFlush(text);
  };
  return {
    push(delta) {
      if (!delta) return;
      buffer += delta;
      if (!cancel) cancel = scheduler.schedule(() => {
        cancel = null;
        flush();
      });
    },
    flush,
    dispose() {
      if (cancel) cancel();
      cancel = null;
      buffer = '';
    },
    get pending() {
      return buffer.length > 0;
    },
  };
}
