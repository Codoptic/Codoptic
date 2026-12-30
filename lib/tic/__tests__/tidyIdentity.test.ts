/**
 * A move keeps a file's inode and modification time. When a step's record was cut off, undo and the restart finish it only if the
 * file at the new name is the very file the plan saw: a file of the same size that the person saved later is left alone.
 * Made-up files in temporary folders only.
 */
import { lstat, mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun, type ApplyHooks } from '../tidy/apply';
import { lastRunId, loadPlan } from '../tidy/journal';
import { tidyTools } from '../tidy/tools';

const past = new Date('2026-01-01T00:00:00Z');
const ctx = { ticId: 'tic_identity', via: 'phone' as const };
const dirs: string[] = [];
let home: string;
let downloads: string;
const original = 'invoice body 0001 '.repeat(4);

const tool = (name: string) => tidyTools({ home }).find((item) => item.spec.name === name)!;
const crash = () => Object.assign(new Error('crashed here'), { code: 'CRASH' });

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-identity-home-'));
  dirs.push(home);
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-identity-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  const src = path.join(downloads, 'Invoice 1.pdf');
  await writeFile(src, original);
  await utimes(src, past, past);
  await tool('tidy_plan').run({ folder: 'Downloads', depth: 0 }, ctx);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function planId(): Promise<string> {
  const { lastPlanId } = await import('../tidy/journal');
  return (await lastPlanId()) ?? '';
}

describe('undo finishes a cut-off move only for the file the plan saw', () => {
  it('leaves a same-size file the person saved at the new name, and does not carry it back', async () => {
    const id = await planId();
    const plan = (await loadPlan(id))!;
    const move = plan.moves[0]!;
    const src = path.join(plan.root, move.from);
    const dst = move.toAbsolute ?? path.join(plan.root, move.to);
    // The move never happens: the record is written, then the process stops before the file is touched.
    const hooks: ApplyHooks = { beforeMove: async (index) => { if (index === 0) throw crash(); } };
    await expect(applyPlan(id, hooks)).rejects.toThrow('crashed here');
    const runId = (await lastRunId())!;
    // Later the person removes the original and saves a different file of the same size where the new name would be.
    await unlink(src);
    const mine = 'Z'.repeat(original.length);
    await mkdir(path.dirname(dst), { recursive: true });
    await writeFile(dst, mine);

    await undoRun(runId).catch(() => undefined);

    expect(await readFile(dst, 'utf8')).toBe(mine);
    expect(await lstat(src).catch(() => null)).toBeNull();
  });

  it('still finishes a move whose record was cut off after the file had really moved', async () => {
    const id = await planId();
    const plan = (await loadPlan(id))!;
    const move = plan.moves[0]!;
    const src = path.join(plan.root, move.from);
    const dst = move.toAbsolute ?? path.join(plan.root, move.to);
    // The file is linked to its new name, then the process stops before the original is removed and before the record.
    const hooks: ApplyHooks = { afterLink: async (index) => { if (index === 0) throw crash(); } };
    await expect(applyPlan(id, hooks)).rejects.toThrow('crashed here');
    const runId = (await lastRunId())!;
    // The original is removed as the step would have done it, so only the new name holds the file.
    await unlink(src);
    expect((await lstat(dst)).isFile()).toBe(true);

    await undoRun(runId);

    // The genuine file is put back at its old name, with its bytes.
    expect(await readFile(src, 'utf8')).toBe(original);
    expect(await lstat(dst).catch(() => null)).toBeNull();
  });
});
