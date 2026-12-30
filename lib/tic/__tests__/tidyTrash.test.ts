import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let root: string;
let trash: string;

beforeEach(async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tic-trash-home-'));
  root = path.join(home, 'Downloads');
  trash = path.join(home, '.Trash');
  await mkdir(root);
  await mkdir(trash);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-trash-state-'));
  dirs.push(home, state);
  process.env.CODOPTIC_STATE_DIR = state;
  // Two files with the same bytes: the later name is the duplicate.
  for (const name of ['a.pdf', 'b.pdf']) {
    await writeFile(path.join(root, name), 'same bytes');
    await utimes(path.join(root, name), past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const plan = async () => {
  const { plan: made } = await planFolder(root, { now: Date.now(), home: path.dirname(root), hash: true, duplicatesTo: 'trash', trashDir: trash });
  await savePlan(made);
  return made;
};

describe('duplicates to the Mac Trash', () => {
  it('moves the duplicate to the Trash with its bytes, and Put it back returns it', async () => {
    const made = await plan();
    expect(made.duplicates).toHaveLength(1);
    const report = await applyPlan(made.id);
    expect(report.moved).toBe(2);
    expect(await readdir(trash)).toEqual(['b.pdf']);
    expect(await readFile(path.join(trash, 'b.pdf'), 'utf8')).toBe('same bytes');
    expect(await readdir(root)).not.toContain('b.pdf');
    const undone = await undoRun(report.runId);
    expect(undone.restored).toBe(2);
    expect(await readdir(trash)).toEqual([]);
    expect(await readFile(path.join(root, 'b.pdf'), 'utf8')).toBe('same bytes');
  });

  it('never replaces a file already in the Trash: the new one gets a number', async () => {
    await writeFile(path.join(trash, 'b.pdf'), 'already in the trash');
    const made = await plan();
    expect(made.duplicates[0]?.toAbsolute).toBe(path.join(trash, 'b 2.pdf'));
    await applyPlan(made.id);
    expect(await readFile(path.join(trash, 'b.pdf'), 'utf8')).toBe('already in the trash');
    expect(await readFile(path.join(trash, 'b 2.pdf'), 'utf8')).toBe('same bytes');
  });

  it('says plainly when the Trash was emptied before Put it back', async () => {
    const made = await plan();
    const report = await applyPlan(made.id);
    await rm(path.join(trash, 'b.pdf'));
    const undone = await undoRun(report.runId);
    expect(undone.kept).toEqual([{ name: 'b.pdf', why: 'Gone from its new place, so it cannot go back.' }]);
  });
});
