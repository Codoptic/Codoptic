import { describe, expect, it } from 'vitest';
import { isWatchingFinish, takeFinishWatch, watchFinish } from '../watchFinish';

describe('Tell me when this finishes', () => {
  it('is said once for the next end of the conversation, then it is off', () => {
    watchFinish('s1', true);
    expect(isWatchingFinish('s1')).toBe(true);
    expect(takeFinishWatch('s1')).toBe(true);
    expect(isWatchingFinish('s1')).toBe(false);
    expect(takeFinishWatch('s1')).toBe(false);
  });

  it('can be turned off before it is used, and touches no other conversation', () => {
    watchFinish('s2', true);
    watchFinish('s3', true);
    watchFinish('s2', false);
    expect(takeFinishWatch('s2')).toBe(false);
    expect(takeFinishWatch('s3')).toBe(true);
  });
});
