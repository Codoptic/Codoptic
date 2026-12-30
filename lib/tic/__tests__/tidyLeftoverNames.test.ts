/**
 * A copy a crash left under its temporary name is removed when the name it was copied from is gone (the move finished) but the
 * name it was copied to holds the same bytes. A leftover whose bytes match neither recorded name is not Tic's to remove.
 * Made-up files in temporary folders only.
 */
import { lstat, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { appendEntry, readEntries, runOfPlan, savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const past = new Date('2026-01-01T00:00:00Z');
const BODIES: Record<string, string> = { 'invoice-a.pdf': 'alpha bytes', 'invoice-b.pdf': 'beta bytes' };
const dirs: string[] = [];

afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function finishedRun(): Promise<{ root: string; runId: string; planId: string; from: string; to: string }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tic-leftover-home-'));
  dirs.push(home);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-leftover-state-'));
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
  await applyPlan(plan.id, { copyOnly: true });
  const runId = (await runOfPlan(plan.id))!;
  const intent = (await readEntries(runId)).find((entry) => entry.t === 'intent' && entry.i === 0);
  if (intent?.t !== 'intent') throw new Error('no intent for the first move');
  return { root, runId, planId: plan.id, from: path.join(root, intent.from), to: path.join(root, intent.to) };
}

/** Records a leftover copy as a crash would have left it: temporary name, folder and both names in the journal. */
async function leftoverOf(runId: string, root: string, from: string, to: string, body: string): Promise<string> {
  const name = path.join(path.dirname(to), '.tic-copy-0123456789ab');
  await writeFile(name, body);
  await appendEntry(runId, { t: 'temp', i: 0, name, folder: path.dirname(to), original: from, target: to });
  return name;
}

describe('a leftover copy after a finished move', () => {
  it('is removed when the name it was copied to holds the same bytes, even though the original name is gone', async () => {
    const { root, runId, from, to } = await finishedRun();
    expect(await lstat(from).catch(() => null)).toBeNull();
    const leftover = await leftoverOf(runId, root, from, to, BODIES['invoice-a.pdf']!);
    await undoRun(runId);
    expect(await lstat(leftover).catch(() => null)).toBeNull();
  });

  it('is kept when its bytes match neither recorded name', async () => {
    const { root, runId, from, to } = await finishedRun();
    const leftover = await leftoverOf(runId, root, from, to, 'half a copy');
    await undoRun(runId);
    expect(await lstat(leftover).catch(() => null)).not.toBeNull();
    // The file that finished its move is still put back: nothing is lost.
    const names = await readdir(root);
    expect(names).toContain('invoice-a.pdf');
  });
});
