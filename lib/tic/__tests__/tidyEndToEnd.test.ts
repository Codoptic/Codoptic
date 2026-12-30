import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { lastPlanId, lastRunId } from '../tidy/journal';
import { tidyTools } from '../tidy/tools';
import type { TicTool } from '../tool';

const past = new Date('2026-01-01T00:00:00Z');
const ctx = { ticId: 'tic_e2e', via: 'phone' as const };
const dirs: string[] = [];
let home: string;
let downloads: string;

/** Every file under a folder, as relative path → SHA-256 of its bytes. */
async function snapshotBytes(dir: string, prefix = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await snapshotBytes(full, rel));
    else out[rel] = createHash('sha256').update(await readFile(full)).digest('hex');
  }
  return out;
}

const tool = (name: string): TicTool => tidyTools({ home }).find((item) => item.spec.name === name)!;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-e2e-home-'));
  dirs.push(home);
  await mkdir(path.join(home, '.Trash'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-e2e-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  const files: Record<string, string> = {
    'Invoice 4411.pdf': 'invoice body '.repeat(50),
    'Screenshot 2026-12-01 at 10.00.00.png': 'png bytes',
    'setup.dmg': 'installer '.repeat(200),
    'family 👨‍👩‍👧.jpg': 'photo',
    'notes.md': '# notes',
    'budget.xlsx': 'sheet',
    'copy of notes.md': '# notes',
    'mystery.xyz': 'unknown',
    '.DS_Store': 'hidden',
    'Holiday/a.jpg': 'aa',
    'Holiday/b.jpg': 'bbb',
    'Mixed/x.jpg': 'x',
    'Mixed/readme.md': 'readme',
  };
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(downloads, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
    await utimes(full, past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('a whole tidy-up, end to end, in a temporary folder', () => {
  it('plans, says yes, stops half way, finishes, puts back, and every byte is the same as before', async () => {
    const before = await snapshotBytes(downloads);
    await tool('tidy_plan').run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
    // The plan number is kept by Tic, not shown: Tidy up applies the plan just made.
    const id = (await lastPlanId()) ?? '';
    expect(id).toMatch(/^[0-9a-f]{8}$/);

    // The yes: the approval card is built from the plan, and applying the plan is what the yes approves.
    const card = await tool('tidy_apply').assess!({ plan: id }, { private: true });
    expect(card.kind).toBe('move');

    // Half way: the apply stops after two steps, as a restart would.
    let steps = 0;
    await expect(applyPlan(id, { now: Date.now(), afterStep: () => { steps += 1; if (steps === 2) throw new Error('restart'); } })).rejects.toThrow('restart');

    // Codoptic starts again; the person picks Finish, which applies the same approved plan and finishes the rest.
    const finished = await tool('tidy_apply').run({ plan: id }, ctx);
    expect(finished.failed).toBeFalsy();
    expect(finished.text).toMatch(/Tidied \d+ files? in Downloads/);
    expect(await readdir(path.join(downloads, 'Invoices and receipts'))).toEqual(['Invoice 4411.pdf']);
    // "copy of notes.md" carries a copy mark, so it is the duplicate sent to the Trash and "notes.md" stays.
    expect(await readdir(path.join(home, '.Trash'))).toEqual(['copy of notes.md']);

    // Put it back: every file returns, and the bytes match the snapshot taken before the tidy-up.
    const undone = await undoRun(await lastRunId());
    expect(undone.kept).toEqual([]);
    expect(await snapshotBytes(downloads)).toEqual(before);
    expect(await readdir(path.join(home, '.Trash'))).toEqual([]);
  }, 60_000);
});
