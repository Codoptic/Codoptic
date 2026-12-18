/**
 * Keyed trailing debounce with a max-wait, used to persist session snapshots. Writing the whole
 * session to IndexedDB per token clones megabytes of JSON; this keeps only the latest snapshot per
 * key and writes it after a quiet period (or at most `maxWaitMs` later during a continuous stream).
 */
export interface DebouncedWriterOptions<T> {
  write: (key: string, value: T) => Promise<void>;
  delayMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (key: string, error: unknown) => void;
}

interface Entry<T> {
  value: T;
  firstQueuedAt: number;
  timer: unknown;
}

export interface DebouncedWriter<T> {
  schedule: (key: string, value: T) => void;
  /** Write one key (or all keys) immediately; resolves when those writes settle. */
  flush: (key?: string) => Promise<void>;
  /** Forget a pending write, e.g. because the record was deleted. */
  cancel: (key: string) => void;
  pendingKeys: () => string[];
}

export function createDebouncedWriter<T>(options: DebouncedWriterOptions<T>): DebouncedWriter<T> {
  const delayMs = options.delayMs ?? 400;
  const maxWaitMs = options.maxWaitMs ?? 2000;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const entries = new Map<string, Entry<T>>();
  const inFlight = new Set<Promise<void>>();

  const writeNow = (key: string): Promise<void> => {
    const entry = entries.get(key);
    if (!entry) return Promise.resolve();
    clearTimer(entry.timer);
    entries.delete(key);
    const promise = options
      .write(key, entry.value)
      .catch((error) => options.onError?.(key, error))
      .finally(() => inFlight.delete(promise));
    inFlight.add(promise);
    return promise;
  };

  return {
    schedule(key, value) {
      const existing = entries.get(key);
      const firstQueuedAt = existing?.firstQueuedAt ?? now();
      if (existing) clearTimer(existing.timer);
      const waited = now() - firstQueuedAt;
      const wait = Math.max(0, Math.min(delayMs, maxWaitMs - waited));
      const timer = setTimer(() => void writeNow(key), wait);
      entries.set(key, { value, firstQueuedAt, timer });
    },
    async flush(key) {
      if (key !== undefined) {
        await writeNow(key);
        return;
      }
      for (const pendingKey of [...entries.keys()]) void writeNow(pendingKey);
      await Promise.all([...inFlight]);
    },
    cancel(key) {
      const entry = entries.get(key);
      if (!entry) return;
      clearTimer(entry.timer);
      entries.delete(key);
    },
    pendingKeys: () => [...entries.keys()],
  };
}
