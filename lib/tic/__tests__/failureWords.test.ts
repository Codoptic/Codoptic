// @vitest-environment node
/** A failed turn or check tells the person the real cause in plain words: never a status code, never a made-up reason. */
import { describe, expect, it } from 'vitest';
import { explainFailure } from '../plainWords';

describe('a failure is explained in plain words', () => {
  it('a model the keys cannot call says so, and the next step, without the status number', () => {
    const text = explainFailure(Object.assign(new Error('No freerouter key can call groq/openai/gpt-oss-120b: every key’s account answered 404 for it.'), { status: 404 }));
    expect(text).not.toMatch(/404/);
    expect(text).toContain('not available on this account');
    expect(text).toContain('Choose another model in Settings');
  });

  it('a rate limit says Tic waits and tries again', () => {
    expect(explainFailure(Object.assign(new Error('Too many requests.'), { status: 429 }))).toContain('Tic waits and tries again');
  });

  it('a plain reason from the service is kept as it is', () => {
    expect(explainFailure(new Error('Your account has no credit left.'))).toBe('Your account has no credit left.');
  });
});
