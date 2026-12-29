import { describe, expect, it } from 'vitest';
import { buildFixPrompt, parseFixResults, startsTicked, ticketedIndexes, type FixableFinding } from '@/lib/code-space/runtime/reviewFixPlan';

const base: FixableFinding = { title: 'Off by one', problem: 'The last row is dropped.', severity: 'high', file: 'lib/rows.ts', line: 12, ruling: 'real' };

describe('which findings are ticked', () => {
  it('ticks a real finding that is not a nit, and nothing else', () => {
    expect(startsTicked(base)).toBe(true);
    expect(startsTicked({ ...base, severity: 'low' })).toBe(false);
    expect(startsTicked({ ...base, ruling: 'dismissed' })).toBe(false);
    expect(startsTicked({ ...base, ruling: 'unchecked' })).toBe(false);
  });

  it('keeps the order, and skips unticked, ruled-out and already answered findings', () => {
    const findings: FixableFinding[] = [
      base,
      { ...base, unticked: true },
      { ...base, ruling: 'dismissed' },
      { ...base, fixStatus: 'fixed' },
      { ...base, file: 'b.ts' },
    ];
    expect(ticketedIndexes(findings)).toEqual([0, 4]);
  });
});

describe('the fixing run is told the findings to check', () => {
  it('names each finding by number, asks for a check first, and asks for the answer block', () => {
    const prompt = buildFixPrompt({ reviewTitle: 'feature/pay against main', findings: [{ index: 3, ...base, suggestion: 'Use <=' }] });
    expect(prompt).toContain('It is a claim to check, not an order.');
    expect(prompt).toContain('1. [high] Off by one (lib/rows.ts:12)');
    expect(prompt).toContain('Suggested: Use <=');
    expect(prompt).toContain('{"results":[{"n":1,"status":"fixed"');
  });
});

describe('reading the fixing run answer', () => {
  it('reads a fenced block and keeps each status and reason', () => {
    const answer = 'Done.\n```json\n{"results":[{"n":1,"status":"fixed","reason":"Used <= now."},{"n":2,"status":"not_fixed","reason":"The caller is outside this repo."}]}\n```';
    const out = parseFixResults(answer, 3);
    expect(out.get(0)).toEqual({ status: 'fixed', reason: 'Used <= now.' });
    expect(out.get(1)).toEqual({ status: 'not_fixed', reason: 'The caller is outside this repo.' });
    expect(out.has(2)).toBe(false);
  });

  it('reads a bare object and ignores an unknown status or a number out of range', () => {
    const out = parseFixResults('{"results":[{"n":1,"status":"fixed"},{"n":2,"status":"maybe"},{"n":9,"status":"fixed"}]}', 2);
    expect([...out.keys()]).toEqual([0]);
  });

  it('gives nothing when there is no answer block', () => {
    expect(parseFixResults('I fixed it.', 2).size).toBe(0);
    expect(parseFixResults('```json\n{not json\n```', 2).size).toBe(0);
  });
});
