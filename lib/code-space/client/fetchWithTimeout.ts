/** Default ceiling for plain (non-streaming) workspace requests. */
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

export interface FetchWithTimeoutInit extends RequestInit {
  /** Overrides the default timeout. Pass 0 to disable (long-lived streams should not use this helper). */
  timeoutMs?: number;
}

export class FetchTimeoutError extends Error {
  constructor(readonly url: string, readonly timeoutMs: number) {
    super(`Request timed out after ${Math.round(timeoutMs / 1000)}s: ${url}`);
    this.name = 'FetchTimeoutError';
  }
}

function describeInput(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.pathname;
  return input.url;
}

/**
 * fetch with a deadline. The caller's `signal` (unmount, project switch) and the timer both abort the
 * request; a timeout rejects with FetchTimeoutError so callers can tell it from a user abort.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: FetchWithTimeoutInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal: callerSignal, ...rest } = init;
  if (timeoutMs <= 0) return fetchImpl(input, { ...rest, signal: callerSignal });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (callerSignal?.aborted) controller.abort();
  else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    return await fetchImpl(input, { ...rest, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw new FetchTimeoutError(describeInput(input), timeoutMs);
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Combine several optional abort signals into one that fires when any of them does. */
export function composeSignals(...signals: Array<AbortSignal | null | undefined>): AbortSignal | undefined {
  const present = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const controller = new AbortController();
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller.signal;
}
