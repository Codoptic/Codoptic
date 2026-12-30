// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { limitFromError } from '../workflowLimits';

describe('limitFromError', () => {
  it('reads a rate limit and its stated wait from the error fields', () => {
    expect(limitFromError(Object.assign(new Error('slow down'), { status: 429, retryAfterMs: 8_000 }))).toEqual({ kind: 'rate_limit', waitMs: 8_000 });
    expect(limitFromError(Object.assign(new Error('x'), { status: 429 }))).toEqual({ kind: 'rate_limit' });
  });

  it('does not read a limit from the words of a message when no typed status exists', () => {
    expect(limitFromError(new Error('429 rate limit reached'))).toBeUndefined();
    expect(limitFromError(Object.assign(new Error('bad request'), { status: 400 }))).toBeUndefined();
  });
});
