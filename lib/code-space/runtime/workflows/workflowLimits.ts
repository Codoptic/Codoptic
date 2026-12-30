import { providerFailureKind, type RetryError } from '@/lib/agent/providers/retry';

/**
 * A model limit read from the error's fields (status, retryAfterMs, code), never from its message. The engine uses the
 * stated wait to resume by itself. A failure with no typed error falls back to the reason's words in the engine (isLimit).
 */
export interface LimitSignal {
  kind: 'rate_limit' | 'gateway_limit';
  /** The reset the provider stated, in milliseconds from now, when it stated one. */
  waitMs?: number;
}

export function limitFromError(err: unknown): LimitSignal | undefined {
  const kind = providerFailureKind(err);
  if (kind !== 'rate_limit' && kind !== 'gateway_limit') return undefined;
  const waitMs = (err as RetryError | null)?.retryAfterMs;
  return { kind, ...(typeof waitMs === 'number' && waitMs >= 0 ? { waitMs } : {}) };
}
