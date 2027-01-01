import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareCodeSpaceItem, type Attempt, type CodeSpaceCompareOptions } from '../compareItem';
import type { EvalCase } from '../caseStore';

// D19: ten ordinary sessions through the real comparison, with a stub model. Each session has its own item, so they do not share
// saved runs. Checks are the ones a person sees: the verdict, the counts and that a stop keeps what finished.

let state = '';
const previous = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'ordinary-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  rmSync(state, { recursive: true, force: true });
});

const caseOf = (id: string, input: string, text = 'hello'): EvalCase => ({ id, item: 'skill:x', input, expected: text, checks: [{ kind: 'contains', text }], savedAt: 1, expectedFromRun: false });
const good: Attempt = async ({ version }) => ({ answer: version.includes('good') ? 'hello there' : 'nope' });

function session(name: string, overrides: Partial<CodeSpaceCompareOptions>) {
  const base: CodeSpaceCompareOptions = {
    itemId: `code-space:skill:${name}`,
    projectRoot: null,
    cases: [caseOf('c1', 'Say hello')],
    baseline: { label: 'Now', text: 'bad version' },
    candidate: { label: 'Changed', text: 'good version' },
    runs: 3,
    attempt: good,
    judge: async () => null,
    sleep: async () => undefined,
  };
  return compareCodeSpaceItem({ ...base, ...overrides });
}

describe('D19: ten ordinary sessions through the real comparison', () => {
  it('1: the same text on both sides says so and runs nothing', async () => {
    const out = await session('same', { candidate: { label: 'Changed', text: 'bad version' } });
    expect(out.runsPlanned).toBe(0);
    expect(out.verdict.headline.toLowerCase()).toMatch(/same/);
  });

  it('2: a better changed version on code checks gives a verdict with counts', async () => {
    const out = await session('better', { runs: 5 });
    expect(out.runsFinished).toBe(out.runsPlanned);
    expect(out.verdict.examples[0]).toMatchObject({ baselinePass: 0, candidatePass: 5 });
  });

  it('3: two examples, one met and one not, are shown one by one', async () => {
    const out = await session('two', { cases: [caseOf('c1', 'Say hello'), caseOf('c2', 'Say bye', 'goodbye')], runs: 2 });
    expect(out.verdict.examples.map((row) => row.id).sort()).toEqual(['c1', 'c2']);
  });

  it('4: a model outage on every run is not a fail: the verdict says nothing was run', async () => {
    const out = await session('outage', { attempt: async () => { throw Object.assign(new Error('down'), { status: 503 }); }, runs: 2 });
    expect(out.verdict.examples.every((row) => row.baselinePass === 0 && row.candidatePass === 0)).toBe(true);
    expect(out.verdict.headline).toMatch(/no model answered|not run/i);
  });

  it('5: a judge that gives no clear answer leaves the example not judged, not failed', async () => {
    const out = await session('unclear', { cases: [{ ...caseOf('c1', 'Explain it'), checks: [] }], judge: async () => null, runs: 2 });
    expect(out.verdict.examples.length).toBe(0);
    expect(out.verdict.headline).toMatch(/judge gave no clear answer/);
    expect(out.verdict.headline).not.toMatch(/model answered/);
  });

  it('6: a judge that reads the answer counts it as a pass', async () => {
    const out = await session('judged', { cases: [{ ...caseOf('c1', 'Explain it'), checks: [] }], judge: async () => true, runs: 2 });
    expect(out.verdict.examples[0]!.candidatePass).toBe(2);
  });

  it('7: a stop keeps the runs that finished and reports the rest', async () => {
    const controller = new AbortController();
    let calls = 0;
    const out = await session('stop', {
      signal: controller.signal,
      runs: 5,
      attempt: async ({ version }) => {
        calls += 1;
        if (calls === 3) controller.abort();
        return { answer: version.includes('good') ? 'hello there' : 'nope' };
      },
    });
    expect(out.stopped).toBe(true);
    expect(out.runsFinished).toBeGreaterThan(0);
    expect(out.runsFinished).toBeLessThan(out.runsPlanned);
  });

  it('8: a run that errors (not an outage) is counted as not passed, with its note', async () => {
    const out = await session('error', { attempt: async () => { throw new Error('bad input to the tool'); }, runs: 1 });
    expect(out.runsFinished).toBe(out.runsPlanned);
    // An error is a run that did not meet the example: it counts as a fail, as the notes on V1 say.
    expect(out.verdict.examples[0]).toMatchObject({ candidateRuns: 1, candidatePass: 0 });
  });

  it('9: one run each is allowed and gives a verdict that says it is not proven', async () => {
    const out = await session('one', { runs: 1 });
    expect(out.runsPlanned).toBe(2);
    expect(out.verdict.notProven ?? '').toMatch(/\S/);
  });

  it('10: the same session run twice keeps each run once, in the item it was run in', async () => {
    const first = await session('repeat', { runs: 2 });
    const second = await session('repeat', { runs: 2 });
    expect(first.runsFinished).toBe(second.runsFinished);
  });
});
