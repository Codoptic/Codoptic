import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planFolder } from '../tidy/planFolder';
import { savePlan } from '../tidy/journal';
import { applyPlan, resumeRun, runStatus, undoRun, UNDO_DAYS } from '../tidy/apply';

const DAY = 86_400_000;
const past = new Date('2026-01-01T00:00:00Z');
const home = '/Users/nobody-here';

let root: string;
let stateDir: string;
const dirs: string[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-state-'));
  dirs.push(root, stateDir);
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function put(name: string, content = name, when: Date = past): Promise<void> {
  await writeFile(path.join(root, name), content);
  await utimes(path.join(root, name), when, when);
}

async function planAndSave(now = Date.now()) {
  const { plan } = await planFolder(root, { now, home, hash: true });
  await savePlan(plan);
  return plan;
}

const listing = async (dir = root) => (await readdir(dir)).sort();

describe('applying one approved plan', () => {
  it('moves files into their groups, keeps names with emoji, and undoes it all', async () => {
    await put('Invoice 4411.pdf', 'invoice');
    await put('Screenshot 2026-12-01 at 10.00.00.png', 'shot');
    await put('setup.dmg', 'installer');
    await put('family 👨‍👩‍👧.jpg', 'photo');
    const plan = await planAndSave();

    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(4);
    expect(report.skipped).toEqual([]);
    expect(await listing()).toEqual(['Installers', 'Invoices and receipts', 'Photos', 'Screenshots']);
    expect(await readFile(path.join(root, 'Photos', 'family 👨‍👩‍👧.jpg'), 'utf8')).toBe('photo');
    expect(await runStatus(report.runId)).toMatchObject({ status: 'applied' });

    const undone = await undoRun(report.runId);
    expect(undone.restored).toBe(4);
    expect(undone.kept).toEqual([]);
    expect(await listing()).toEqual(['Invoice 4411.pdf', 'Screenshot 2026-12-01 at 10.00.00.png', 'family 👨‍👩‍👧.jpg', 'setup.dmg']);
    expect(await readFile(path.join(root, 'setup.dmg'), 'utf8')).toBe('installer');
    expect(await runStatus(report.runId)).toMatchObject({ status: 'undone' });
  });

  it('keeps a file\'s modified time when it moves', async () => {
    await put('Invoice 1.pdf');
    const plan = await planAndSave();
    await applyPlan(plan.id);
    const moved = await stat(path.join(root, 'Invoices and receipts', 'Invoice 1.pdf'));
    expect(Math.round(moved.mtimeMs)).toBe(Math.round(past.getTime()));
  });

  it('finishes after a crash in the middle, then undoes everything', async () => {
    for (const name of ['a.pdf', 'b.pdf', 'c.jpg', 'd.jpg', 'e.dmg']) await put(name, name);
    const plan = await planAndSave();
    let steps = 0;
    await expect(applyPlan(plan.id, { afterStep: () => { steps += 1; if (steps === 2) throw new Error('power cut'); } })).rejects.toThrow('power cut');
    const runId = await latestRunId();
    expect(await runStatus(runId)).toMatchObject({ status: 'applying' });

    const finished = await resumeRun(runId);
    expect(finished.moved).toBe(3);
    expect(await runStatus(runId)).toMatchObject({ status: 'applied' });
    expect(await listing()).toEqual(['Documents', 'Installers', 'Photos']);
    const undone = await undoRun(runId);
    expect(undone.restored).toBe(5);
    expect(await listing()).toEqual(['a.pdf', 'b.pdf', 'c.jpg', 'd.jpg', 'e.dmg']);
  });

  it('finishes a move that crashed between linking the new name and removing the old one', async () => {
    await put('Invoice 9.pdf', 'nine');
    const plan = await planAndSave();
    await expect(applyPlan(plan.id, { afterLink: () => { throw new Error('crash between steps'); } })).rejects.toThrow('crash between steps');
    const runId = await latestRunId();
    // Both names exist at this point: the new one holds the file, and the old one has not been removed yet.
    expect(await listing()).toEqual(['Invoice 9.pdf', 'Invoices and receipts']);
    await resumeRun(runId);
    expect(await listing()).toEqual(['Invoices and receipts']);
    expect(await readFile(path.join(root, 'Invoices and receipts', 'Invoice 9.pdf'), 'utf8')).toBe('nine');
  });

  it('leaves a file alone when it changed between the plan and the yes', async () => {
    await put('Invoice 1.pdf', 'old');
    await put('Invoice 2.pdf', 'second');
    const plan = await planAndSave();
    await put('Invoice 1.pdf', 'a much longer and different body');
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(1);
    expect(report.skipped).toEqual([{ name: 'Invoice 1.pdf', why: expect.stringMatching(/Changed since the plan/) }]);
    expect(await readFile(path.join(root, 'Invoice 1.pdf'), 'utf8')).toBe('a much longer and different body');
  });

  it('names a file that is gone by the time of the yes', async () => {
    await put('Invoice 1.pdf');
    const plan = await planAndSave();
    await rm(path.join(root, 'Invoice 1.pdf'));
    const report = await applyPlan(plan.id);
    expect(report.skipped).toEqual([{ name: 'Invoice 1.pdf', why: expect.stringMatching(/Gone since the plan/) }]);
  });

  it('never overwrites: a file that appeared at the destination is kept, and named', async () => {
    await put('Invoice 1.pdf', 'mine');
    const plan = await planAndSave();
    await mkdir(path.join(root, 'Invoices and receipts'));
    await writeFile(path.join(root, 'Invoices and receipts', 'Invoice 1.pdf'), 'someone else');
    const report = await applyPlan(plan.id);
    expect(report.skipped[0]!.why).toMatch(/A file with that name is now in the folder/);
    expect(await readFile(path.join(root, 'Invoices and receipts', 'Invoice 1.pdf'), 'utf8')).toBe('someone else');
    expect(await readFile(path.join(root, 'Invoice 1.pdf'), 'utf8')).toBe('mine');
  });

  it('does not move a file changed in the last minute', async () => {
    await put('Invoice 1.pdf');
    const plan = await planAndSave();
    await writeFile(path.join(root, 'Invoice 1.pdf'), 'typing right now');
    const report = await applyPlan(plan.id, { now: Date.now() });
    expect(report.moved).toBe(0);
    expect(report.skipped[0]!.why).toMatch(/last minute|Changed since/);
  });
});

describe('undo', () => {
  it('names what could not go back, and leaves it as it is', async () => {
    await put('Invoice 1.pdf', 'one');
    await put('Invoice 2.pdf', 'two');
    const plan = await planAndSave();
    const report = await applyPlan(plan.id);
    // The person edits one moved file, and another name is reused in the folder.
    await writeFile(path.join(root, 'Invoices and receipts', 'Invoice 1.pdf'), 'edited later, longer');
    await writeFile(path.join(root, 'Invoice 2.pdf'), 'a new file with the old name');
    const undone = await undoRun(report.runId);
    expect(undone.restored).toBe(0);
    expect(undone.kept.map((item) => item.name).sort()).toEqual(['Invoice 1.pdf', 'Invoice 2.pdf']);
    expect(undone.kept.find((item) => item.name === 'Invoice 1.pdf')?.why).toMatch(/Changed since Tic moved it/);
    expect(undone.kept.find((item) => item.name === 'Invoice 2.pdf')?.why).toMatch(/taken its old place/);
    expect(await readFile(path.join(root, 'Invoice 2.pdf'), 'utf8')).toBe('a new file with the old name');
    expect(await runStatus(report.runId)).toMatchObject({ status: 'partly-undone' });
  });

  it('refuses after 30 days', async () => {
    await put('Invoice 1.pdf');
    const plan = await planAndSave();
    const report = await applyPlan(plan.id);
    const later = (((await runStatus(report.runId))?.appliedAt) ?? 0) + (UNDO_DAYS + 1) * DAY;
    await expect(undoRun(report.runId, { now: later })).rejects.toThrow(/30 days/);
    expect(await listing(path.join(root, 'Invoices and receipts'))).toEqual(['Invoice 1.pdf']);
  });

  it('undoes an interrupted run as far as it went', async () => {
    await put('Invoice 1.pdf');
    await put('Invoice 2.pdf');
    const plan = await planAndSave();
    await expect(applyPlan(plan.id, { afterStep: () => { throw new Error('stop'); } })).rejects.toThrow('stop');
    const runId = await latestRunId();
    const undone = await undoRun(runId);
    expect(undone.restored).toBe(1);
    expect(await listing()).toEqual(['Invoice 1.pdf', 'Invoice 2.pdf']);
  });
});

/** The newest run folder in the state folder, by name, which carries the time it was started. */
async function latestRunId(): Promise<string> {
  const metas = (await readdir(path.join(stateDir, 'tic', 'tidy', 'runs'))).filter((name) => name.endsWith('.meta.json')).sort();
  return (metas[metas.length - 1] ?? '').replace(/\.meta\.json$/, '');
}

describe('moving a loose subfolder as one item', () => {
  it('moves the folder whole, and undo puts it back with its contents', async () => {
    await mkdir(path.join(root, 'Holiday'));
    await writeFile(path.join(root, 'Holiday', 'a.jpg'), 'aa');
    await writeFile(path.join(root, 'Holiday', 'b.jpg'), 'bbb');
    await utimes(path.join(root, 'Holiday', 'a.jpg'), past, past);
    await utimes(path.join(root, 'Holiday', 'b.jpg'), past, past);
    await utimes(path.join(root, 'Holiday'), past, past);
    const plan = await planAndSave();
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(1);
    expect(await listing(path.join(root, 'Photos', 'Holiday'))).toEqual(['a.jpg', 'b.jpg']);
    const undone = await undoRun(report.runId);
    expect(undone.restored).toBe(1);
    expect(await listing()).toEqual(['Holiday']);
    expect(await readFile(path.join(root, 'Holiday', 'b.jpg'), 'utf8')).toBe('bbb');
  });

  it('leaves a folder alone when something inside changed between the plan and the yes', async () => {
    await mkdir(path.join(root, 'Holiday'));
    await writeFile(path.join(root, 'Holiday', 'a.jpg'), 'aa');
    await utimes(path.join(root, 'Holiday', 'a.jpg'), past, past);
    await utimes(path.join(root, 'Holiday'), past, past);
    const plan = await planAndSave();
    await writeFile(path.join(root, 'Holiday', 'new.jpg'), 'added after the plan');
    const report = await applyPlan(plan.id);
    expect(report.moved).toBe(0);
    expect(report.skipped[0]?.why).toMatch(/Changed since the plan/);
    expect(await listing(path.join(root, 'Holiday'))).toEqual(['a.jpg', 'new.jpg']);
  });
});
