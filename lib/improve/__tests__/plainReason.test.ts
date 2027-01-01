import { describe, expect, it } from 'vitest';
import { improveViewOf, plainReason } from '../view';
import type { LoopState } from '../state';

// V2_J still to do: the reason under "Not kept" is for a statistician. Plain words on the card; the figures stay in a tooltip.

describe('the reason for a change that was not kept, in plain words', () => {
  it('says the two numbers and that the runs vary more than the gain', () => {
    expect(plainReason('Not proven better: median 4.85 against 5.45, 10 and 10 runs, spread 3.400, p 0.040.')).toBe('Too close to tell: 4.85 against 5.45, and the runs vary by more than that.');
  });

  it('says the runs were too few when the gain is larger than the spread', () => {
    expect(plainReason('Not proven better: median 4.00 against 5.45, 3 and 3 runs, spread 0.400, p 0.200.')).toBe('Too close to tell: 4.00 against 5.45, and there were too few runs to be sure.');
  });

  it('does not blame the number of runs when both sides had ten (the usual decision size)', () => {
    expect(plainReason('Not proven better: median 2.500 against 3.000, 10 and 10 runs, spread 0.300, p 0.001.')).toBe('Too close to tell: 2.500 against 3.000, and the gain did not hold up across the runs.');
  });

  it('leaves other reasons as they are', () => {
    expect(plainReason('Worse: median 6.00 against 5.00, 10 and 10 runs, spread 0.300, p 0.001.')).toBeNull();
  });

  it('keeps the figures on the round for the tooltip', () => {
    const state = { version: 1, settings: { direction: 'lower' }, status: 'running', start: null, best: null, running: null, note: '', usedMs: 0, ruledOut: [], rounds: [{ n: 1, idea: 'cache', status: 'discarded', reason: 'Not proven better: median 4.85 against 5.45, 10 and 10 runs, spread 3.400, p 0.040.', files: [], at: 1 }] } as unknown as LoopState;
    const row = improveViewOf(state, { status: 'active', maxMs: 0, usedMs: 0 }, null, 2).rounds[0]!;
    expect(row.reason).toBe('Too close to tell: 4.85 against 5.45, and the runs vary by more than that.');
    expect(row.figures).toContain('spread 3.400');
  });
});
