/**
 * Bounded retry wrapper with exponential backoff + jitter.
 *
 * Honors Retry-After (capped) when the underlying error carries one. Otherwise
 * starts at 2s and caps at 60s, for up to `maxAttempts` retries (default 8) or
 * until the signal aborts. A whole-request timeout is retried at most
 * `maxTimeoutRetries` times (default 1): each one already cost minutes.
 *
 * Every retry emits a notice via the supplied listener so the UI can show
 * "Retrying in 8s (attempt 3)" inside the loading animation.
 */

import type { RetryListener } from './types';
import { isBudgetSpent, MODEL_CALL_REQUESTS, type RetryBudget } from './requestBudget';

export interface RetryError extends Error {
  status?: number;
  retryAfterMs?: number;
  code?: string;
  headers?: Headers | Record<string, string | string[] | undefined>;
}

export { MODEL_CALL_REQUESTS, RetryBudget } from './requestBudget';

export interface RetryOptions {
  /** Shared requests for this model call. See requestBudget.ts. */
  retryBudget?: RetryBudget;
  /**
   * True when the provider spends the budget itself, once per request it sends (key rotation included). Then an attempt
   * spends nothing here, or the same request would be counted twice.
   */
  budgetCountsRequests?: boolean;
  signal?: AbortSignal;
  onRetry?: RetryListener;
  /** Override default classification — return true if `err` is retryable. */
  isRetryable?: (err: unknown) => boolean;
  baseDelayMs?: number;
  capDelayMs?: number;
  /** When set, 429 waits use the 1–8s Retry-After cap. Other in-flight workers are not blocked. */
  cooldownKey?: string;
  cooldownMinMs?: number;
  cooldownMaxMs?: number;
  maxAttempts?: number;
  /** Retries allowed for errors marked `timedOut` (a stalled request). Default 1. */
  maxTimeoutRetries?: number;
  /**
   * The longest wait a server's Retry-After is honoured for. Default: the backoff cap (60 s). An unattended run sets it to
   * the time it has left, so a stated wait is kept in full rather than cut to a minute and asked again too soon.
   */
  maxStatedWaitMs?: number;
}

const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const TRANSIENT_MESSAGE_RE =
  /\b(?:5\d\d|server had an error|internal server error|bad gateway|service unavailable|gateway timeout|temporarily unavailable|overloaded|timeout|ETIMEDOUT|ECONNRESET|fetch failed|network|socket hang up|rate limit|too many requests)/i;

function statusFromMessage(message: string | undefined): number | undefined {
  if (!message) return undefined;
  const match = message.match(/\b(?:HTTP\s*)?(429|5\d\d)\b/i);
  return match?.[1] ? Number(match[1]) : undefined;
}

function retryAfterFromHeaders(headers: RetryError['headers']): number | undefined {
  if (!headers) return undefined;
  const raw =
    headers instanceof Headers
      ? headers.get('retry-after')
      : headers['retry-after'] ?? headers['Retry-After'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  const secs = Number(value);
  if (!Number.isNaN(secs)) return secs * 1000;
  const dateMs = Date.parse(value);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - Date.now());
}

const PERMANENT_QUOTA_RE = /\b(insufficient_quota|quota exceeded|exceeded your current quota|billing|payment required|credit balance)\b/i;
const RETRYABLE_4XX = new Set([408, 409, 425, 429]);

/**
 * Root Cause vs Logic (M1): the message regex ran even when a real status was present, so a 400 or
 * 401 whose body mentioned "timeout" or "rate limit" was retried eight times, any TypeError
 * (including programming errors) was retried, and permanent quota 429s were retried. A known
 * status now decides on its own; message sniffing only applies when no status exists.
 */
export function defaultIsRetryable(err: unknown): boolean {
  if (isBudgetSpent(err)) return false;
  const e = err as RetryError;
  if ((err as { name?: string })?.name === 'AbortError') return false;
  const message = typeof e?.message === 'string' ? e.message : '';
  if (PERMANENT_QUOTA_RE.test(message)) return false;
  if (typeof e?.status === 'number') {
    if (e.status >= 500 && e.status < 600) return true;
    return RETRYABLE_4XX.has(e.status);
  }
  if (typeof e?.code === 'string' && TRANSIENT_ERROR_CODES.has(e.code)) return true;
  const sniffed = statusFromMessage(message);
  if (sniffed !== undefined) return true; // only 429 / 5xx are sniffed
  if (e instanceof TypeError) return /fetch failed|network|terminated|socket|ECONN|other side closed/i.test(message);
  return TRANSIENT_MESSAGE_RE.test(message);
}

/** A provider outage, named by what it was. The bench reads these from events, so an outage is never graded as the agent failing. */
export type ProviderFailureKind = 'rate_limit' | 'upstream' | 'model_missing' | 'no_first_token' | 'gateway_limit';

/**
 * Which provider outage an error is, read from its fields only (timedOut, status, code), never from its message. Undefined for
 * anything else, so an agent or programming error is not labelled an outage. A 404 is taken as a missing model or endpoint.
 */
export function providerFailureKind(err: unknown): ProviderFailureKind | undefined {
  const e = err as (RetryError & { timedOut?: boolean }) | undefined;
  if (!e || typeof e !== 'object') return undefined;
  if (e.timedOut === true) return 'no_first_token';
  if (e.code === 'key_pool_exhausted' || e.status === 402 || e.status === 413) return 'gateway_limit';
  if (e.code === 'model_not_entitled' || e.status === 404) return 'model_missing';
  if (e.status === 429) return 'rate_limit';
  if (typeof e.status === 'number' && e.status >= 500 && e.status < 600) return 'upstream';
  return undefined;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function rateLimitCooldownDelay(err: RetryError, fallbackDelayMs: number, opts: RetryOptions, stated: boolean): number | null {
  const status = typeof err.status === 'number' ? err.status : statusFromMessage(err.message);
  const message = err.message ?? '';
  const isRateLimited = status === 429 || /\b(rate limit|too many requests|quota)\b/i.test(message);
  if (!isRateLimited) return null;
  // Root Cause vs Logic: a shared 15s–10min cooldown parked every worker after one 429.
  // Only this failing request waits. A wait the server states is kept (up to the backoff cap): asking again at 8 s when it
  // said 60 spends an attempt on a certain refusal. Without one, the jitter is held to 1–8s.
  if (stated) return Math.max(fallbackDelayMs, opts.cooldownMinMs ?? 1_000);
  if (!opts.cooldownKey) return fallbackDelayMs;
  const min = opts.cooldownMinMs ?? 1_000;
  const max = opts.cooldownMaxMs ?? 8_000;
  return Math.min(Math.max(fallbackDelayMs, min), max);
}

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const isRetryable = opts.isRetryable ?? defaultIsRetryable;
  const base = opts.baseDelayMs ?? 2000;
  const cap = opts.capDelayMs ?? 60_000;
  // With a budget, the budget is the limit (one key gets the same count as three); the 8-retry default is for calls without one.
  // A step the agent loop owns gets one attempt here: the loop waits between tries and counts them (see codeAgentLoop).
  const maxAttempts = opts.maxAttempts ?? (opts.retryBudget?.isLoopOwned() ? 0 : opts.retryBudget ? MODEL_CALL_REQUESTS : 8);
  const maxTimeoutRetries = opts.maxTimeoutRetries ?? 1;
  let attempt = 0;
  let timeouts = 0;
  let lastError: unknown;
  for (;;) {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (opts.retryBudget && !opts.budgetCountsRequests && !opts.retryBudget.take()) throw lastError ?? opts.retryBudget.spent();
    opts.retryBudget?.beginAttempt();
    try {
      return await fn();
    } catch (err) {
      if (!isBudgetSpent(err)) {
        lastError = err;
        opts.retryBudget?.noteFailure(err);
      }
      if (isBudgetSpent(err) || !isRetryable(err)) throw err;
      attempt++;
      if (attempt > maxAttempts) throw err;
      if ((err as { timedOut?: boolean }).timedOut && ++timeouts > maxTimeoutRetries) throw err;
      const retryError = err as RetryError;
      // Root Cause vs Logic: SDKs surface transient failures inconsistently (status, code, headers, or only a message like "500 The server had an error..."). Normalize the common shapes here so every provider benefits from the same retry behavior.
      const status = typeof retryError.status === 'number' ? retryError.status : statusFromMessage(retryError.message);
      // A server may ask for an hour; never park a run longer than the backoff cap.
      const rawRetryAfter = retryError.retryAfterMs ?? retryAfterFromHeaders(retryError.headers);
      const fromHeader = rawRetryAfter === undefined ? undefined : Math.min(rawRetryAfter, opts.maxStatedWaitMs ?? cap);
      const exponential = Math.min(cap, base * 2 ** (attempt - 1));
      const jittered = fromHeader ?? Math.round(exponential * (0.5 + Math.random() * 0.5));
      const cooldownDelay = rateLimitCooldownDelay(retryError, jittered, opts, fromHeader !== undefined);
      const reason = status
        ? `HTTP ${status}`
        : retryError.code
        ? retryError.code
        : retryError.message?.slice(0, 80) ?? 'transient error';
      opts.onRetry?.({ attempt, delayMs: cooldownDelay ?? jittered, reason });
      await delay(cooldownDelay ?? jittered, opts.signal);
    }
  }
}

/** Parse a fetch Response error into a RetryError. */
export async function makeRetryError(res: Response): Promise<RetryError> {
  const err: RetryError = new Error(`${res.status} ${res.statusText}`);
  err.status = res.status;
  err.headers = res.headers;
  const retryAfter = res.headers.get('retry-after');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (!Number.isNaN(secs)) err.retryAfterMs = secs * 1000;
  }
  try {
    const body = await res.text();
    if (body) err.message = `${err.message}: ${body.slice(0, 240)}`;
  } catch {
    /* ignore */
  }
  return err;
}
