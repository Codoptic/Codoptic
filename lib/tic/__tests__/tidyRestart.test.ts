import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';
import { cutOffTidyUps, offerCutOffTidyUps } from '../tidy/restart';

const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-restart-root-'));
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-restart-state-'));
  dirs.push(root, state);
  process.env.CODOPTIC_STATE_DIR = state;
  for (const name of ['Invoice 1.pdf', 'Invoice 2.pdf', 'setup.dmg']) {
    await writeFile(path.join(root, name), name);
    await utimes(path.join(root, name), past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('a tidy-up cut off by a restart', () => {
  it('is offered in one line with Finish and Put it back, and nothing is changed by the offer', async () => {
    const { plan } = await planFolder(root, { now: Date.now(), home: '/Users/nobody-here' });
    await savePlan(plan);
    await expect(applyPlan(plan.id, { afterStep: () => { throw new Error('restart'); } })).rejects.toThrow('restart');

    const cut = await cutOffTidyUps();
    expect(cut).toHaveLength(1);
    expect(cut[0]?.moved).toBe(1);

    const written: Array<{ role: string; text: string; choices?: { options: string[] } }> = [];
    const offered = await offerCutOffTidyUps('tic_test', async (_ticId, entry) => {
      written.push({ role: entry.role, text: entry.text, choices: entry.choices });
    });
    expect(offered).toBe(1);
    // An ordinary message from Tic with the two buttons, not a small note: the words say what happened and no plan number.
    expect(written[0]?.role).toBe('tic');
    expect(written[0]?.text).toMatch(/cut off after 1 file, so it is not finished/);
    expect(written[0]?.text).not.toMatch(/plan [0-9a-f]{8}/);
    expect(written[0]?.choices?.options).toEqual(['Finish', 'Put it back']);
  });

  it('Put it back puts the cut-off run back', async () => {
    const { plan } = await planFolder(root, { now: Date.now(), home: '/Users/nobody-here' });
    await savePlan(plan);
    await expect(applyPlan(plan.id, { afterStep: () => { throw new Error('restart'); } })).rejects.toThrow('restart');
    const [item] = await cutOffTidyUps();
    const undone = await undoRun(item?.runId);
    expect(undone.restored).toBe(1);
  });
});
