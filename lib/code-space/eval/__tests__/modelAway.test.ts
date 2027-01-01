// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EvalCase } from '../caseStore';
import { compareCodeSpaceItem, type Attempt } from '../compareItem';

// E1 point 3: the model goes away in the middle of a comparison. The sleep between tries is injected and recorded, so no real timer
// runs. A model that comes back lets the comparison go on; one that stays away stops it and says how far it got. A run that failed
// only because the model was away is never counted as a failed example.

let state: string;
let previousState: string | undefined;
beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-model-away-'));
  previousState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  await rm(state, { recursive: true, force: true });
});

const caseOf = (id: string): EvalCase => ({ id, item: 'agent:away', input: `Question ${id}`, expected: 'Says hi', checks: [{ kind: 'contains', text: 'hi' }], savedAt: 0, expectedFromRun: false });
const cases = [caseOf('a1'), caseOf('a2'), caseOf('a3')];
const away = () => Object.assign(new Error('The model did not answer.'), { status: 503 });

/** An attempt that answers "hi" while `isAway(call)` is false, and is away otherwise. `calls` counts every try, retries included. */
function modelThat(isAway: (call: number) => boolean) {
  let calls = 0;
  const attempt: Attempt = async () => {
    calls += 1;
    if (isAway(calls)) throw away();
    return { answer: 'hi there' };
  };
  return { attempt, calls: () => calls };
}

function runWith(attempt: Attempt, sleeps: number[], itemId: string) {
  return compareCodeSpaceItem({
    itemId: `code-space:${itemId}`,
    projectRoot: null,
    cases,
    baseline: { label: 'Now', text: 'Say hi.' },
    candidate: { label: 'Changed', text: 'Say hi warmly.' },
    runs: 5,
    attempt,
    judge: async () => null,
    sleep: async (ms) => { sleeps.push(ms); },
  });
}

describe('E1 point 3: the model is away', () => {
  it('a short gap: the comparison waits, goes on, and every run counts', async () => {
    // Tries 7 and 8 are away; the next try answers. Each run gets up to two retries, so no run is lost.
    const model = modelThat((call) => call === 7 || call === 8);
    const sleeps: number[] = [];
    const out = await runWith(model.attempt, sleeps, 'agent:away-short');
    expect(out.stopped).toBe(false);
    expect(out.stoppedEarly).toBeUndefined();
    expect(out.runsFinished).toBe(30);
    expect(sleeps).toEqual([2000, 4000]);
    expect(out.verdict.examples.every((row) => row.baselineRuns === 5 && row.candidateRuns === 5)).toBe(true);
  });

  it('a long gap: stops after three runs in a row with no answer, says how many runs finished, and counts no outage as a fail', async () => {
    // The model answers the first 12 tries' runs, then stays away. Tries 13 onward are all away.
    const model = modelThat((call) => call > 12);
    const sleeps: number[] = [];
    const out = await runWith(model.attempt, sleeps, 'agent:away-long');
    expect(out.stopped).toBe(false);
    expect(out.stoppedEarly).toMatch(/^12 of 30 runs finished\. The model did not answer in 3 runs in a row/);
    // 12 runs finished: every one is counted, and none of the outage runs is counted as a run that finished.
    expect(out.runsFinished).toBe(12);
    const counted = out.verdict.examples.reduce((sum, row) => sum + row.baselineRuns + row.candidateRuns, 0);
    expect(counted).toBe(12);
    expect(out.verdict.examples.reduce((sum, row) => sum + row.baselinePass + row.candidatePass, 0)).toBe(12);
    // Three outage runs, each tried three times: two sleeps each, no real wait. Calls: 12 answered, then 3 x 3 away.
    expect(sleeps).toEqual([2000, 4000, 2000, 4000, 2000, 4000]);
    expect(model.calls()).toBe(12 + 9);
  });
});
