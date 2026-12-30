/**
 * The journal write that records a move as done can fail after the original has already been removed. The file is then only in
 * its new place, so the run must record it as done (not as skipped "in two places"), and undo must put it back.
 * Made-up files in temporary folders only.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan, testHooks, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const past = new Date('2026-01-01T00:00:00Z');
const BODIES: Record<string, string> = { 'invoice-a.pdf': 'alpha bytes', 'invoice-b.pdf': 'beta bytes', 'invoice-c.pdf': 'gamma bytes' };
const dirs: string[] = [];

afterEach(async () => {
  testHooks.beforeJournalWrite = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function fresh(): Promise<{ root: string; planId: string }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tic-done-home-'));
  dirs.push(home);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-done-state-'));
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
  return { root, planId: plan.id };
}

describe('a done record that fails after the original is removed', () => {
  it('is written again, so the file is not reported as in two places, and undo puts it back', async () => {
    const { root, planId } = await fresh();
    // The first journal write after an original has gone is the done record for that move: fail it, once.
    let faulted = false;
    testHooks.beforeJournalWrite = () => {
      if (faulted) return;
      if (Object.keys(BODIES).some((name) => !existsSync(path.join(root, name)))) {
        faulted = true;
        throw new Error('No space left on device');
      }
    };
    const report = await applyPlan(planId);
    testHooks.beforeJournalWrite = undefined;
    expect(faulted, 'the fault was reached').toBe(true);
    expect(report.skipped.filter((item) => /two places/.test(item.why))).toEqual([]);
    const undone = await undoRun(undefined);
    expect(undone.kept).toEqual([]);
    for (const [name, body] of Object.entries(BODIES)) expect(await readFile(path.join(root, name), 'utf8')).toBe(body);
  });
});
