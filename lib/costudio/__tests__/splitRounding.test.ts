/**
 * A shot a spoken line made longer has a length with more than a tenth of a second in it (the line plus its breath). A split of
 * that shot must keep every later shot where it is. The split once rounded the second half to a tenth, which moved the shots after
 * it by up to a twentieth of a second, and so refused the split as "would move a later shot".
 */
import { describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { place, type Spoken } from '../timeline';
import { project, shot } from './fixtures';

describe('a split of a shot a line made longer keeps the later shots where they are', () => {
  it('splits a shot whose placed length has hundredths in it, at a whole second', () => {
    const line = 'The bakery opens early on Main Street.';
    // A line of 7.558563 s: the shot is placed at 7.958563 s, so its second half is not a whole tenth.
    const words = line.split(' ').map((text, i) => ({ text, start: i * 0.2, end: i * 0.2 + 0.2 }));
    const spoken: Spoken = { s1: { seconds: 7.558563, words }, s3: { seconds: 2.187625, words: [{ text: 'Short.', start: 0, end: 2 }] } };
    const base = project({ shots: [shot('s1', { seconds: 5, line }), shot('s2', { seconds: 5 }), shot('s3', { seconds: 2, line: 'Short.' })] });
    const before = place(base, spoken);
    expect(before.placed[0]!.seconds).toBeCloseTo(7.958563, 6);
    const split = apply(base, [{ op: 'split_shot', id: 's1', at: 2 }], { spoken, newId: () => 'n1' });
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    const after = place(split.project, spoken);
    // Every later shot and line starts where it did before the split.
    const later = before.placed.slice(1);
    later.forEach((p, k) => {
      const q = after.placed[k + 2]!;
      expect(Math.abs(q.start - p.start)).toBeLessThan(1e-4);
      if (p.speech !== undefined) expect(Math.abs((q.speech ?? -1) - p.speech)).toBeLessThan(1e-4);
    });
    expect(Math.abs(after.total - before.total)).toBeLessThan(1e-4);
  });
});
