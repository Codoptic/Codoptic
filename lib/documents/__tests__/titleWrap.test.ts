import { describe, expect, it } from 'vitest';
import { oneWordLastLine } from '../check';

describe('title check: a title must not end on one word', () => {
  it('flags a title whose last line is a single word', () => {
    // 4 in at 40 pt holds 12 characters a line: "Costs for", "the garden", "plan".
    expect(oneWordLastLine('Costs for the garden plan', 4, 40)).toBe(true);
  });
  it('passes a title whose last line has two words', () => {
    // 6 in at 40 pt holds 18 characters: "Costs for the", "garden plan".
    expect(oneWordLastLine('Costs for the garden plan', 6, 40)).toBe(false);
  });
  it('passes a title on one line, and a one-word title', () => {
    expect(oneWordLastLine('Costs', 6, 40)).toBe(false);
    expect(oneWordLastLine('Costs for the garden plan', 20, 40)).toBe(false);
  });
});
