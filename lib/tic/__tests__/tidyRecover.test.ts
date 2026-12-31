import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { tidyCardText } from '../tidy/card';
import { planFolder } from '../tidy/planFolder';

const run = promisify(execFile);
const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
const locked: string[] = [];
let home: string;
let root: string;
let trash: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-recover-home-'));
  dirs.push(home);
  root = path.join(home, 'Downloads');
  trash = path.join(home, '.Trash');
  await mkdir(root);
  await mkdir(trash);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-recover-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  for (const file of locked.splice(0)) await run('/usr/bin/chflags', ['nouchg', file]).catch(() => undefined);
  await chmod(trash, 0o755).catch(() => undefined);
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function file(rel: string, body: string, when = past): Promise<string> {
  const full = path.join(root, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, body);
  await utimes(full, when, when);
  return full;
}

async function planIt(extra: Record<string, unknown> = {}) {
  const { plan } = await planFolder(root, { now: Date.now(), home, hash: true, ...extra } as Parameters<typeof planFolder>[1]);
  await savePlan(plan);
  return plan;
}

// The locks are set with macOS's chflags, so these run only where that program is (the Mac). Linux has no such flag: skipped there.
describe.skipIf(!existsSync('/usr/bin/chflags'))('a file that macOS will not let go of', () => {
  it.each([true, false])('skips the locked file with its reason, leaves no second copy, and finishes the rest (copyOnly=%s)', async (copyOnly) => {
    const locked1 = await file('invoice-a-locked.pdf', 'invoice A');
    await file('invoice-b.pdf', 'invoice B');
    await run('/usr/bin/chflags', ['uchg', locked1]);
    locked.push(locked1);
    const plan = await planIt();
    const report = await applyPlan(plan.id, { copyOnly });
    expect(report.moved).toBe(1);
    expect(report.skipped).toHaveLength(1);
    expect(report.skipped[0]!.name).toBe('invoice-a-locked.pdf');
    expect(report.skipped[0]!.why).toMatch(/^It is locked or protected by macOS, so /);
    expect(await readFile(locked1, 'utf8')).toBe('invoice A');
    expect(await readdir(path.join(root, 'Invoices and receipts'))).toEqual(['invoice-b.pdf']);
  });

  it('is not left "applying": a later resume ends and undo puts the moved file back', async () => {
    const locked1 = await file('invoice-a-locked.pdf', 'invoice A');
    await file('invoice-b.pdf', 'invoice B');
    await run('/usr/bin/chflags', ['uchg', locked1]);
    locked.push(locked1);
    const plan = await planIt();
    const first = await applyPlan(plan.id, { copyOnly: true });
    const again = await applyPlan(plan.id).catch((error: Error) => error.message);
    expect(typeof again).toBe('string');
    const undone = await undoRun(first.runId);
    expect(undone.restored).toBe(1);
    expect(undone.kept).toEqual([]);
    expect(await readFile(path.join(root, 'invoice-b.pdf'), 'utf8')).toBe('invoice B');
  });
});

describe('copies keep their bytes and their time', () => {
  it('puts a copied file back with no "changed since" fault, though a copy keeps only whole seconds of time', async () => {
    await file('c.pdf', 'copied bytes', new Date(past.getTime() + 123));
    const plan = await planIt();
    const report = await applyPlan(plan.id, { copyOnly: true });
    expect(report.moved).toBe(1);
    const undone = await undoRun(report.runId);
    expect(undone.restored).toBe(1);
    expect(undone.kept).toEqual([]);
    expect(await readFile(path.join(root, 'c.pdf'), 'utf8')).toBe('copied bytes');
  });

  it('keeps the original when the copy does not match before the original is removed', async () => {
    await file('d.pdf', 'original 1');
    const plan = await planIt();
    const report = await applyPlan(plan.id, {
      copyOnly: true,
      beforeCompare: async (_index, dst) => {
        // Same length, different bytes: a size check alone would not catch this.
        await writeFile(dst, 'original 2');
      },
    });
    expect(report.moved).toBe(0);
    expect(report.skipped[0]!.why).toMatch(/The copy did not match the file/);
    expect(await readFile(path.join(root, 'd.pdf'), 'utf8')).toBe('original 1');
    expect(await readdir(path.join(root, 'Invoices and receipts')).catch(() => [])).toEqual([]);
  });
});

describe('undo when the old folder is gone', () => {
  it('makes the old folder again and puts the file back into it', async () => {
    await file('x.jpg', 'picture bytes');
    const plan = await planIt();
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(1);
    // The journal's record of where the file came from is pointed at a folder that no longer exists.
    const runFile = path.join(process.env.CODOPTIC_STATE_DIR!, 'tic', 'tidy', 'runs', `${report.runId}.jsonl`);
    await writeFile(runFile, (await readFile(runFile, 'utf8')).replace(/"from":"x\.jpg"/g, '"from":"Gone/x.jpg"'));
    const undone = await undoRun(report.runId);
    expect(undone.kept).toEqual([]);
    expect(undone.restored).toBe(1);
    expect(await readFile(path.join(root, 'Gone', 'x.jpg'), 'utf8')).toBe('picture bytes');
  });
});

describe('which duplicate is kept', () => {
  it('keeps the name with no copy mark, and moves "report (1).pdf"', async () => {
    await file('report (1).pdf', 'same report', new Date('2025-01-01T00:00:00Z'));
    await file('report.pdf', 'same report', new Date('2026-06-01T00:00:00Z'));
    const plan = await planIt();
    expect(plan.duplicates.map((move) => move.from)).toEqual(['report (1).pdf']);
    expect(plan.duplicates[0]!.keptAs).toBe('report.pdf');
  });

  it('with no copy marks, keeps the oldest', async () => {
    await file('x.txt', 'same words', new Date('2026-06-01T00:00:00Z'));
    await file('y.txt', 'same words', new Date('2025-01-01T00:00:00Z'));
    const plan = await planIt();
    expect(plan.duplicates.map((move) => move.from)).toEqual(['x.txt']);
    expect(plan.duplicates[0]!.keptAs).toBe('y.txt');
  });

  it('does not move a duplicate when the kept file has changed since the plan', async () => {
    await file('report.pdf', 'same report');
    await file('report (1).pdf', 'same report');
    const plan = await planIt();
    // Same length, different bytes, same time: the kept file is no longer the one that was compared.
    await writeFile(path.join(root, 'report.pdf'), 'SAME REPORT');
    await utimes(path.join(root, 'report.pdf'), past, past);
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(1);
    expect(report.skipped[0]!.why).toMatch(/The file kept in its place has changed/);
    expect(await readFile(path.join(root, 'report (1).pdf'), 'utf8')).toBe('same report');
  });

  it('does not move a duplicate when the kept file has gone', async () => {
    await file('report.pdf', 'same report');
    await file('report (1).pdf', 'same report');
    const plan = await planIt();
    await rm(path.join(root, 'report.pdf'));
    const report = await applyPlan(plan.id);
    expect(report.skipped.map((item) => item.why).join(' ')).toMatch(/The file kept in its place is gone/);
  });
});

describe('a Trash that macOS refuses', () => {
  it('sends the duplicate to _Duplicates, says so, and put back returns it', async () => {
    await file('e.pdf', 'dup bytes');
    await file('e (1).pdf', 'dup bytes');
    const plan = await planIt({ duplicatesTo: 'trash', trashDir: trash });
    await chmod(trash, 0o500);
    const report = await applyPlan(plan.id);
    expect(report.trashFellBack).toBe(1);
    expect(tidyCardText({ folder: 'Downloads', moved: 1, left: [], trashFellBack: 1 })).toMatch(/refused Tic, so 1 duplicate went to _Duplicates instead/);
    expect(await readdir(path.join(root, '_Duplicates'))).toEqual(['e (1).pdf']);
    expect(await readFile(path.join(root, '_Duplicates', 'e (1).pdf'), 'utf8')).toBe('dup bytes');
    await chmod(trash, 0o755);
    const undone = await undoRun(report.runId);
    expect(undone.kept).toEqual([]);
    expect(await readFile(path.join(root, 'e (1).pdf'), 'utf8')).toBe('dup bytes');
    expect(await readdir(trash)).toEqual([]);
  });
});
