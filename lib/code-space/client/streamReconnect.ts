import { createAbortError, readSseStream, type MalformedSseInfo, type SseFrame } from './sseStream';

export interface ReconnectPolicy {
  /** Consecutive failed resume attempts allowed before giving up. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

// Patient by default: a dropped connection should heal by itself. Waiting offline does not use attempts (see below),
// and a wake signal ends a backoff early, so these bound only a server that is up on the network but not answering.
export const DEFAULT_RECONNECT_POLICY: ReconnectPolicy = { maxAttempts: 12, baseDelayMs: 500, maxDelayMs: 20_000 };

/** Exponential backoff with full jitter (AWS style): random in [0, min(max, base * 2^attempt)]. */
export function backoffDelayMs(attempt: number, policy: ReconnectPolicy = DEFAULT_RECONNECT_POLICY, random: () => number = Math.random): number {
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(random() * ceiling);
}

export type StreamConnectionState =
  | { kind: 'live' }
  | { kind: 'reconnecting'; attempt: number; maxAttempts: number; delayMs: number };

export interface StreamWithReconnectOptions {
  /** First connection (the POST that starts the run). Its failure is never retried: that would start a second run. Not used with `resumeFirst`. */
  openInitial?: () => Promise<Response>;
  /**
   * Reattach mode: there is no POST to make because the run already exists, so the first connection is
   * a resume (immediately, without backoff) and the resume-only "stop at terminal" rule applies to it.
   */
  resumeFirst?: boolean;
  /** Cursor to resume from when nothing has been received yet (reattach after a page reload). */
  initialLastEventId?: string | null;
  /** Resume connection (GET /runs/{id}/stream with Last-Event-ID). */
  openResume: (lastEventId: string | null) => Promise<Response>;
  /** False until a run id is known: without one there is nothing to resume. */
  canResume: () => boolean;
  onEvent: (data: unknown, frame: SseFrame, source: 'initial' | 'resume') => void | Promise<void>;
  onMalformed?: (info: MalformedSseInfo) => void;
  /** True once a terminal event was handled: ends the resume stream (which stays open after completion) and suppresses reconnects. */
  isTerminal: () => boolean;
  onConnectionState?: (state: StreamConnectionState) => void;
  /** Throws on a non-ok initial response (caller formats the message). */
  assertInitialOk?: (response: Response) => Promise<void>;
  signal: AbortSignal;
  policy?: ReconnectPolicy;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  /** Ends a backoff wait early (network back, tab visible again after a sleep). */
  waitForWake?: (signal: AbortSignal) => Promise<void>;
  /** True while the device has no network: attempts are not used up, the client waits for `waitForOnline` instead. */
  isOffline?: () => boolean;
  waitForOnline?: (signal: AbortSignal) => Promise<void>;
}

export interface StreamWithReconnectResult {
  outcome: 'terminal' | 'ended_without_terminal' | 'resume_failed';
  lastEventId: string | null;
  malformedCount: number;
  reconnectAttempts: number;
  /** Last network/HTTP error that triggered a reconnect, for the failure message. */
  lastError?: unknown;
  /** With `resume_failed`: 'rejected' means the server answered that it will not serve this run (unknown run, auth); 'unreachable' means every attempt failed to connect. */
  reason?: 'rejected' | 'unreachable';
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Waits out a backoff, or less if `wake` fires first. An abort of `signal` rejects either way. */
async function sleepOrWake(
  ms: number,
  signal: AbortSignal,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>,
  wake?: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!wake) return sleep(ms, signal);
  const inner = new AbortController();
  const forward = () => inner.abort();
  signal.addEventListener('abort', forward, { once: true });
  try {
    await Promise.race([sleep(ms, inner.signal), wake(inner.signal)]);
  } finally {
    inner.abort();
    signal.removeEventListener('abort', forward);
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Reads the run stream; if it drops before a terminal event, reconnects to the resume endpoint with
 * the last seen event id (so only newer events replay), backing off between tries. Attempts reset
 * whenever a connection delivers at least one event, so only a dead server exhausts the budget.
 */
export async function streamWithReconnect(options: StreamWithReconnectOptions): Promise<StreamWithReconnectResult> {
  const policy = options.policy ?? DEFAULT_RECONNECT_POLICY;
  const sleep = options.sleep ?? abortableSleep;
  let lastEventId: string | null = options.initialLastEventId ?? null;
  let malformedCount = 0;
  let reconnectAttempts = 0;
  let consecutiveFailures = 0;
  let lastError: unknown;

  const read = async (response: Response, source: 'initial' | 'resume') => {
    if (!response.body) throw new Error('The stream did not return a response body.');
    const before = lastEventId;
    let delivered = 0;
    try {
      const result = await readSseStream(response.body, {
        signal: options.signal,
        initialLastEventId: lastEventId,
        onEvent: async (data, frame) => {
          delivered += 1;
          await options.onEvent(data, frame, source);
        },
        onLastEventId: (id) => {
          lastEventId = id;
        },
        onMalformed: (info) => {
          malformedCount += 1;
          options.onMalformed?.(info);
        },
        // The initial POST stream closes by itself, and events may legitimately follow a terminal one
        // (run.completed after agent_done). The resume stream never closes, so only it stops at terminal.
        stopWhen: source === 'resume' ? options.isTerminal : undefined,
      });
      lastEventId = result.lastEventId;
      return { progressed: delivered > 0 || lastEventId !== before };
    } catch (error) {
      if (isAbort(error) || options.signal.aborted) throw error;
      lastError = error;
      return { progressed: delivered > 0 || lastEventId !== before, failed: true };
    }
  };

  let immediateResume = Boolean(options.resumeFirst);
  let outcome: { progressed: boolean } = { progressed: false };
  if (!immediateResume) {
    if (!options.openInitial) throw new Error('openInitial is required unless resumeFirst is set.');
    const initial = await options.openInitial();
    if (options.assertInitialOk) await options.assertInitialOk(initial);
    outcome = await read(initial, 'initial');
    if (outcome.progressed) consecutiveFailures = 0;
  }

  while (true) {
    if (options.isTerminal()) {
      return { outcome: 'terminal', lastEventId, malformedCount, reconnectAttempts };
    }
    if (options.signal.aborted) throw createAbortError();
    if (!options.canResume()) {
      return { outcome: 'ended_without_terminal', lastEventId, malformedCount, reconnectAttempts, lastError };
    }
    if (immediateResume) {
      // First reattach connection: no failure to back off from yet.
      immediateResume = false;
    } else {
      // No network: wait for it instead of burning attempts that cannot succeed.
      while (options.isOffline?.() && options.waitForOnline) {
        options.onConnectionState?.({ kind: 'reconnecting', attempt: Math.max(1, consecutiveFailures), maxAttempts: policy.maxAttempts, delayMs: 0 });
        await options.waitForOnline(options.signal);
      }
      consecutiveFailures += 1;
      if (consecutiveFailures > policy.maxAttempts) {
        return { outcome: 'resume_failed', lastEventId, malformedCount, reconnectAttempts, lastError, reason: 'unreachable' };
      }
      const delayMs = backoffDelayMs(consecutiveFailures, policy, options.random);
      options.onConnectionState?.({ kind: 'reconnecting', attempt: consecutiveFailures, maxAttempts: policy.maxAttempts, delayMs });
      await sleepOrWake(delayMs, options.signal, sleep, options.waitForWake);
    }
    reconnectAttempts += 1;
    try {
      const response = await options.openResume(lastEventId);
      if (!response.ok) {
        lastError = new Error(`Resume request failed with HTTP ${response.status}.`);
        // A 4xx other than rate limiting will not heal by retrying (unknown run, auth).
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          return { outcome: 'resume_failed', lastEventId, malformedCount, reconnectAttempts, lastError, reason: 'rejected' };
        }
        continue;
      }
      options.onConnectionState?.({ kind: 'live' });
      outcome = await read(response, 'resume');
      if (outcome.progressed) consecutiveFailures = 0;
    } catch (error) {
      if (isAbort(error) || options.signal.aborted) throw error;
      lastError = error;
    }
  }
}
