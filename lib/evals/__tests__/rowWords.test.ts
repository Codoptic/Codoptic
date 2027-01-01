/** A row says which way an unproven change went, so a change is never read as "same". */
import { describe, expect, it } from 'vitest';
import { rowWord } from '../rowWords';

const row = (status: 'better' | 'worse' | 'same' | 'not enough runs', baselinePass: number, candidatePass: number, runs = 3) =>
  ({ status, baselinePass, baselineRuns: runs, candidatePass, candidateRuns: runs });

describe('rowWord', () => {
  it('an unproven rise from 0 of 3 to 3 of 3 says it went up, not "same"', () => {
    expect(rowWord(row('same', 0, 3))).toBe('up, not proven');
    expect(rowWord(row('same', 3, 0))).toBe('down, not proven');
  });

  it('equal rates stay "same", and proven changes keep their word', () => {
    expect(rowWord(row('same', 2, 2))).toBe('same');
    expect(rowWord(row('better', 0, 9, 9))).toBe('better');
    expect(rowWord(row('worse', 9, 0, 9))).toBe('worse');
  });

  it('too few runs on a side is "not enough runs", never a change', () => {
    expect(rowWord(row('not enough runs', 0, 3))).toBe('not enough runs');
    expect(rowWord({ status: 'same', baselinePass: 0, baselineRuns: 0, candidatePass: 1, candidateRuns: 1 })).toBe('not enough runs');
  });
});
