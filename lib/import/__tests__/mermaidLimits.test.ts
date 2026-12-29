import { describe, expect, it } from 'vitest';
import { convertMermaid, MermaidImportError } from '../mermaid';

/** Time for one conversion, in ms. The budget is generous: the point is that the cost stays linear, not that it is fast. */
const timed = (source: string) => {
  const started = performance.now();
  let error: unknown = null;
  try {
    convertMermaid(source);
  } catch (err) {
    error = err;
  }
  return { ms: performance.now() - started, error };
};

describe('Mermaid converter cost on long runs', () => {
  it.each([
    ['equals and spaces', (n: number) => `flowchart LR\nA --> B\nC == ${' '.repeat(n)}x`],
    ['dashes and spaces', (n: number) => `flowchart LR\nA --> B\nC -- ${' '.repeat(n)}x`],
    ['dotted and spaces', (n: number) => `flowchart LR\nA --> B\nC -. ${' '.repeat(n)}x`],
  ])('takes linear time for %s', (_, make) => {
    const small = timed(make(1000));
    const big = timed(make(4000));
    // Quadratic or cubic growth would make 4x the length cost 16x or 64x; linear stays near 4x. Allow generous noise.
    expect(big.ms).toBeLessThan(Math.max(200, small.ms * 16));
  }, 60_000);

  it('gives a plain message for a source too large to draw, without trying it', () => {
    const result = timed(`flowchart LR\n${'A --> B\n'.repeat(20_000)}`);
    expect(result.error).toBeInstanceOf(MermaidImportError);
    expect((result.error as Error).message).toMatch(/too large/);
    expect(result.ms).toBeLessThan(2000);
  });

  it('gives a plain message for a diagram with too many nodes', () => {
    const lines = ['flowchart LR'];
    for (let i = 0; i < 2000; i++) lines.push(`N${i} --> N${i + 1}`);
    const result = timed(lines.join('\n'));
    expect(result.error).toBeInstanceOf(MermaidImportError);
    expect((result.error as Error).message).toMatch(/too many/);
  });
});
