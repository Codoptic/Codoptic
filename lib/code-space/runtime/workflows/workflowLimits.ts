import { providerFailureKind, type RetryError } from '@/lib/agent/providers/retry';

/**
 * A model limit read from the error's fields (status, retryAfterMs, code), never from its message. The engine uses the
 * stated wait to resume by itself. A failure with no typed error falls back to the reason's words in the engine (isLimit).
 */
export interface LimitSignal {
  kind: 'rate_limit' | 'gateway_limit' | 'model_missing';
  /** The reset the provider stated, in milliseconds from now, when it stated one. */
  waitMs?: number;
  /** For a model the provider cannot give just now: the model, so the card can name it. */
  model?: string;
}

/**
 * A model that no key can call just now (404 on every key) usually comes back by itself: the key pool skips such a key for five
 * minutes. The run waits this long, then tries again.
 */
export const MODEL_MISSING_WAIT_MS = 5 * 60_000;
/** After this long without the model, the person is told once and the run tries hourly. */
export const MODEL_MISSING_LONG_AFTER_MS = 6 * 60 * 60_000;
export const MODEL_MISSING_LONG_WAIT_MS = 60 * 60_000;

/** How long to wait before the next try for a model that has been missing for `waitedMs`, and whether this is the long wait. */
export function modelMissingWait(waitedMs: number): { waitMs: number; long: boolean } {
  const long = waitedMs >= MODEL_MISSING_LONG_AFTER_MS;
  return { waitMs: long ? MODEL_MISSING_LONG_WAIT_MS : MODEL_MISSING_WAIT_MS, long };
}

export function limitFromError(err: unknown): LimitSignal | undefined {
  const kind = providerFailureKind(err);
  const model = (err as { model?: unknown } | null)?.model;
  const named = typeof model === 'string' && model.length > 0 ? { model } : {};
  if (kind === 'model_missing') return { kind, waitMs: MODEL_MISSING_WAIT_MS, ...named };
  if (kind !== 'rate_limit' && kind !== 'gateway_limit') return undefined;
  const waitMs = (err as RetryError | null)?.retryAfterMs;
  return { kind, ...(typeof waitMs === 'number' && waitMs >= 0 ? { waitMs } : {}) };
}
