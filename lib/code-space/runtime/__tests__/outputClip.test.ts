import { describe, expect, it } from 'vitest';
import { clipHeadTail } from '../outputClip';

describe('clipHeadTail', () => {
  it('returns short output unchanged', () => {
    expect(clipHeadTail('ok', 100, 'a1')).toBe('ok');
  });

  it('keeps the start and the end, so the failing summary survives', () => {
    const noise = Array.from({ length: 2000 }, (_, i) => `PASS case ${i}`).join('\n');
    const output = `${noise}\nFAIL case 2001\nExpected 1 to equal 2\nTests: 1 failed`;
    const clipped = clipHeadTail(output, 4000, 'art-1');
    expect(clipped.length).toBeLessThan(4300);
    expect(clipped).toContain('PASS case 0');
    expect(clipped).toContain('Tests: 1 failed');
    expect(clipped).toContain('Expected 1 to equal 2');
    expect(clipped).toMatch(/characters omitted from the middle; read full output via read_artifact id=art-1/);
  });
});
