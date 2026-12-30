import { lstat, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planFolder } from '../tidy/planFolder';
import { savePlan } from '../tidy/journal';
import { applyPlan, undoRun } from '../tidy/apply';

const past = new Date('2026-01-01T00:00:00Z');
const home = path.join(os.tmpdir(), 'tic-cut-home');
let root: string;
let stateDir: string;
const dirs: string[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tic-cut-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-cut-state-'));
  dirs.push(root, stateDir);
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function put(name: string, content = name): Promise<void> {
  await writeFile(path.join(root, name), content);
  await utimes(path.join(root, name), past, past);
}

const journalOf = (runId: string) => path.join(stateDir, 'tic', 'tidy', 'runs', `${runId}.jsonl`);

describe('undo after the journal was cut off', () => {
  it('puts back a file whose done line was cut off, instead of leaving it in its new place', async () => {
    await put('Invoice 4411.pdf', 'invoice');
    await put('setup.dmg', 'installer');
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(2);

    // A crash mid-write loses the last line the journal had: here, the done line of the last step.
    const lines = (await readFile(journalOf(report.runId), 'utf8')).split('\n').filter(Boolean);
    const lastDone = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.includes('"t":"done"')).at(-1)!;
    await writeFile(journalOf(report.runId), lines.filter((_, index) => index !== lastDone.index).join('\n') + '\n');

    const undone = await undoRun(report.runId);
    expect(undone.kept).toEqual([]);
    expect(undone.restored).toBe(2);
    expect((await readdir(root)).sort()).toEqual(['Invoice 4411.pdf', 'setup.dmg']);
  });
});

describe('undo after a person deleted a moved file', () => {
  it('removes the folder Tic made for it, so nothing empty is left behind', async () => {
    await put('setup.dmg', 'installer');
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(1);
    await (await import('node:fs/promises')).unlink(path.join(root, 'Installers', 'setup.dmg'));

    const undone = await undoRun(report.runId);
    expect(undone.kept.map((item) => item.name)).toEqual(['setup.dmg']);
    expect(await readdir(root)).toEqual([]);
  });
});

describe('a journal cut off mid-line', () => {
  it('keeps the next entry on its own line, so it is not glued to the cut-off one', async () => {
    const { appendEntry, readEntries, newRunId } = await import('../tidy/journal');
    const runId = newRunId(Date.now());
    await appendEntry(runId, { t: 'done', i: 0 });
    // A crash mid-write: the next line is cut short and its newline never written.
    await writeFile(journalOf(runId), (await readFile(journalOf(runId), 'utf8')) + '{"t":"done","i":1,"size":2');
    await appendEntry(runId, { t: 'undone', i: 0 });
    expect(await readEntries(runId)).toEqual([{ t: 'done', i: 0 }, { t: 'undone', i: 0 }]);
  });
});

describe('a full disk while a step is being written', () => {
  it('removes the folder it made for a step whose journal line could not be written', async () => {
    const { testHooks } = await import('../tidy/apply');
    await put('setup.dmg', 'installer');
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    // The first journal line of the run (the step's intent) fails once, as a full disk would.
    let failed = false;
    testHooks.beforeJournalWrite = () => {
      if (failed) return;
      failed = true;
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    try {
      const report = await applyPlan(plan.id);
      expect(report.moved).toBe(0);
      expect(report.skipped).toHaveLength(1);
    } finally {
      testHooks.beforeJournalWrite = undefined;
    }
    expect(await readdir(root)).toEqual(['setup.dmg']);
    expect(await readFile(path.join(root, 'setup.dmg'), 'utf8')).toBe('installer');
  });
});

describe('a file changed while it is being copied', () => {
  it('takes back its copy and the folder Tic made for it, and keeps the original where it is', async () => {
    const { applyPlan: apply } = await import('../tidy/apply');
    await put('setup.dmg', 'installer');
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const report = await apply(plan.id, {
      copyOnly: true,
      // Saved after the copy is made and before it is compared: the original is touched, so it must not be moved.
      beforeCompare: async () => {
        const later = new Date(Date.now() + 5_000);
        await utimes(path.join(root, 'setup.dmg'), later, later);
      },
    });
    expect(report.moved).toBe(0);
    expect(report.skipped.map((item) => item.why)).toEqual(['Changed while it was being copied, so it stays where it is.']);
    expect(await readdir(root)).toEqual(['setup.dmg']);
  });
});

describe('two tidy-ups of one folder at once', () => {
  it('moves each file once and loses none when the same plan is started twice', async () => {
    await put('Invoice 4411.pdf', 'invoice');
    await put('setup.dmg', 'installer');
    await put('family.jpg', 'photo');
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const results = await Promise.allSettled([applyPlan(plan.id), applyPlan(plan.id)]);
    const found: string[] = [];
    for (const rel of await readdir(root, { recursive: true })) {
      if ((await lstat(path.join(root, rel))).isFile()) found.push(await readFile(path.join(root, rel), 'utf8'));
    }
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(found.sort()).toEqual(['installer', 'invoice', 'photo']);
  });
});
