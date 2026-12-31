import { describe, expect, it } from 'vitest';
import { transientTurnWait } from '../codeAgentLoop';

// When every key is resting, the pool says how long (up to its 5-minute cap). The wait shown is the wait used, so the loop
// must wait the full time the pool gave, not a shorter default cap.
describe('a stated wait is the wait shown and used', () => {
  it('a five-minute key rest is waited in full (the loop showed 120 s while the key rested 300 s)', () => {
    const allKeysResting = Object.assign(new Error('All deepseek keys are busy or rate limited.'), { status: 429, retryAfterMs: 300_000 });
    expect(transientTurnWait(allKeysResting, 0)).toBe(300_000);
  });
});
