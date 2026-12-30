/**
 * A journal write that fails (a full disk, a folder that cannot be written) must never lose a file. For every write in turn,
 * during apply, resume and undo, each file's bytes must still exist in the folder, and a retry must finish or put back.
 * Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan, resumeRun, runStatus, undoRun } from '../tidy/apply';
import { readEntries, runOfPlan, savePlan, type JournalEntry } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';
import { testHooks } from '../tidy/apply';

const past = new Date('2026-01-01T00:00:00Z');
const BODIES: Record<string, string> = { 'invoice-a.pdf': 'alpha bytes', 'invoice-b.pdf': 'beta bytes', 'invoice-c.pdf': 'gamma bytes' };
const dirs: string[] = [];

afterEach(async () => {
  testHooks.beforeJournalWrite = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function fresh(): Promise<{ root: string; home: string; planId: string }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tic-loss-home-'));
  dirs.push(home);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-loss-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  const root = path.join(home, 'Downloads');
  await mkdir(root);
  for (const [name, body] of Object.entries(BODIES)) {
    await writeFile(path.join(root, name), body);
    await utimes(path.join(root, name), past, past);
  }
  const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
  await savePlan(plan);
  return { root, home, planId: plan.id };
}

/** Every regular file's bytes under the folder, at any depth. */
async function bodiesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await bodiesUnder(full)));
    else if (entry.isFile()) out.push(await readFile(full, 'utf8'));
  }
  return out;
}

/** Each original's bytes must still be somewhere in the folder: nothing is lost, even when it is in two places. */
async function expectNothingLost(root: string): Promise<void> {
  const found = await bodiesUnder(root);
  for (const body of Object.values(BODIES)) expect(found, `bytes "${body}" are gone`).toContain(body);
}

/** Makes the Nth journal write fail once. Returns whether the fault was reached. */
function failWrite(n: number): () => boolean {
  let count = 0;
  let hit = false;
  testHooks.beforeJournalWrite = () => {
    count += 1;
    if (count === n) {
      hit = true;
      throw new Error('No space left on device');
    }
  };
  return () => hit;
}

describe.each([false, true])('a journal write that fails (copyOnly=%s)', (copyOnly) => {
  it('loses no file at any write during apply, and a retry finishes the run', async () => {
    for (let n = 1; n < 60; n += 1) {
      const { root, planId } = await fresh();
      const hit = failWrite(n);
      await applyPlan(planId, { copyOnly }).catch(() => undefined);
      testHooks.beforeJournalWrite = undefined;
      await expectNothingLost(root);
      const runId = (await runOfPlan(planId))!;
      if ((await runStatus(runId))?.status === 'applying') await resumeRun(runId, { copyOnly });
      await expectNothingLost(root);
      for (const body of Object.values(BODIES)) expect((await bodiesUnder(root)).filter((item) => item === body)).toHaveLength(1);
      if (!hit()) break;
    }
  });

  it('loses no file at any write during undo, and a retry puts every file back', async () => {
    for (let n = 1; n < 40; n += 1) {
      const { root, planId } = await fresh();
      await applyPlan(planId, { copyOnly });
      const runId = (await runOfPlan(planId))!;
      const hit = failWrite(n);
      await undoRun(runId).catch(() => undefined);
      testHooks.beforeJournalWrite = undefined;
      await expectNothingLost(root);
      const retry = await undoRun(runId);
      expect(retry.kept, `write ${n}: a retry still has files kept`).toEqual([]);
      for (const [name, body] of Object.entries(BODIES)) expect(await readFile(path.join(root, name), 'utf8')).toBe(body);
      await expectNothingLost(root);
      if (!hit()) break;
    }
  });
});

describe('a copy a crash left behind', () => {
  it('is removed on resume only under the name the journal recorded, and the other stray file stays', async () => {
    const { root, planId } = await fresh();
    await expect(applyPlan(planId, {
      copyOnly: true,
      afterLink: () => {
        throw new Error('power cut');
      },
    })).rejects.toThrow('power cut');
    const runId = (await runOfPlan(planId))!;
    const recorded = (await readEntries(runId)).filter((entry): entry is Extract<JournalEntry, { t: 'temp' }> => entry.t === 'temp');
    expect(recorded.length).toBeGreaterThan(0);
    // The crash left the copy under its recorded name, in the recorded folder.
    const leftover = recorded[0]!;
    await writeFile(leftover.name, 'half a copy');
    // Something else with the same prefix was not recorded: it is not Tic's to remove.
    const stray = path.join(path.dirname(leftover.name), '.tic-copy-000000000000');
    await writeFile(stray, 'not recorded');
    await resumeRun(runId, { copyOnly: true });
    await expect(readFile(leftover.name, 'utf8')).rejects.toThrow();
    expect(await readFile(stray, 'utf8')).toBe('not recorded');
    await expectNothingLost(root);
  });
});
