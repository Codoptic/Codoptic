// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { limitFromError, MODEL_MISSING_WAIT_MS, modelMissingWait } from '../workflowLimits';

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

describe('a model the provider cannot give just now (404 on every key)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is a pause that resumes by itself after five minutes, naming the model', () => {
    const error = Object.assign(new Error('No key can call fr-code: every key account answered 404 for it.'), { status: 404, code: 'model_not_entitled', model: 'fr-code' });
    expect(limitFromError(error)).toEqual({ kind: 'model_missing', waitMs: 5 * 60_000, model: 'fr-code' });
    expect(MODEL_MISSING_WAIT_MS).toBe(5 * 60_000);
  });

  it('waits five minutes at a time for six hours, then tells the person once and tries hourly', () => {
    expect(modelMissingWait(0)).toEqual({ waitMs: 5 * 60_000, long: false });
    expect(modelMissingWait(5 * 60 * 60_000)).toEqual({ waitMs: 5 * 60_000, long: false });
    expect(modelMissingWait(6 * 60 * 60_000)).toEqual({ waitMs: 60 * 60_000, long: true });
    expect(modelMissingWait(30 * 60 * 60_000)).toEqual({ waitMs: 60 * 60_000, long: true });
  });
});

