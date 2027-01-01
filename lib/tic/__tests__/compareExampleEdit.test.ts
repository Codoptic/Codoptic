/**
 * A comparison's kept runs belong to the example they were run on, not to its position in the list. An example edited, removed
 * or moved between a comparison and its Continue keeps only its own runs (V1_E4 point 4).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseIdsOf, compareAgent, type CompareSide } from '../agents/compareAgent';

const E1 = { input: 'Week 1 numbers', expected: 'Totals for week 1' };
const E2 = { input: 'Week 2 numbers', expected: 'Totals for week 2' };

describe('runs are kept per example, by its text', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'compare-example-edit-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('an id follows the example text: the same text has the same id, an edited text a new one, and duplicates are told apart', () => {
    expect(caseIdsOf([E1, E2])).toEqual(caseIdsOf([{ ...E1 }, { ...E2 }]));
    expect(caseIdsOf([E1, E2])[0]).not.toBe(caseIdsOf([{ ...E1, expected: 'Changed' }, E2])[0]);
    // Moved in the list, an example keeps its id.
    expect(caseIdsOf([E2, E1])[1]).toBe(caseIdsOf([E1, E2])[0]);
    const twice = caseIdsOf([E1, E1]);
    expect(new Set(twice).size).toBe(2);
  });

  it('after an example is edited, Continue runs that example again and keeps the runs of the unchanged one', async () => {
    const calls: string[] = [];
    const side = (label: string, text: string): CompareSide => ({ label, text, runExample: async (input) => { calls.push(`${label}:${input}`); return 'answer'; } });
    const judge = async () => true;
    const base = { itemId: 'tic:edit:Totals', baseline: side('earlier', 'A'), candidate: side('now', 'B'), judge, runs: 1 };

    const first = await compareAgent({ ...base, examples: [E1, E2], startRun: 0 });
    expect(calls).toHaveLength(4);
    expect(first.runsFinished).toBe(4);

    // E1 is edited between the comparison and its Continue. Only E1 (both sides) runs again; E2's kept runs are not run again.
    calls.length = 0;
    const edited = { input: E1.input, expected: 'Totals for week 1, with tax' };
    const second = await compareAgent({ ...base, examples: [edited, E2], startRun: 0, resume: true });
    expect(calls.sort()).toEqual(['earlier:Week 1 numbers', 'now:Week 1 numbers']);
    expect(second.runsFinished).toBe(4);

    // Same examples in another order: nothing is run again, and the verdict is read from the same runs.
    calls.length = 0;
    const moved = await compareAgent({ ...base, examples: [E2, edited], startRun: 0, resume: true });
    expect(calls).toEqual([]);
    expect(moved.runsFinished).toBe(4);
  });
});
