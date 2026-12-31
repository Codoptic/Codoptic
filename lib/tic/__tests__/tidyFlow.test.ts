import { lastPlanId } from '../tidy/journal';
/**
 * The whole flow the owner would use, in a temporary home with made-up files and no model: plan 60 files, one yes, Put it
 * back; a keep-tidy rule that tidies a new file and then stops; one folder watch. Nothing real is read or changed.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWatch, listWatches } from '../watches';
import { createKeepTidy, runKeepTidy, runKeepTidyDue, stopKeepTidy, readRules } from '../tidy/keepTidy';
import { tidyTools } from '../tidy/tools';
import type { TicTool } from '../tool';

const TIC = 'tic_flow';
const ctx = { ticId: TIC, via: 'phone' as const };
const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;

const tool = (name: string): TicTool => tidyTools({ home }).find((item) => item.spec.name === name)!;
const names = async (dir: string): Promise<string[]> => (await readdir(dir)).filter((item) => !item.startsWith('.')).sort();

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-flow-home-'));
  dirs.push(home);
  await mkdir(path.join(home, '.Trash'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-flow-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  // 60 made-up files: invoices, screenshots, installers and a few odd ones.
  for (let i = 0; i < 60; i += 1) {
    const kind = i < 20 ? `Invoice ${1000 + i}.pdf` : i < 40 ? `Screenshot 2026-12-${String((i % 28) + 1).padStart(2, '0')} at 10.00.00.png` : i < 50 ? `setup-${i}.dmg` : `misc ${i}.xyz`;
    const full = path.join(downloads, kind);
    await writeFile(full, `file ${i} `.repeat(20));
    await utimes(full, past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the whole tidy flow, with made-up files', () => {
  it('plans 60 files, applies on one yes, and puts everything back', async () => {
    const before = await names(downloads);
    expect(before).toHaveLength(60);
    await tool('tidy_plan').run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
    const id = (await lastPlanId()) ?? '';
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    const card = await tool('tidy_apply').assess!({ plan: id }, { private: true });
    expect(card.kind).toBe('move');
    const finished = await tool('tidy_apply').run({ plan: id }, ctx);
    expect(finished.failed).toBeFalsy();
    expect((await names(downloads)).length).toBeLessThan(60);
    const back = await tool('tidy_undo').run({}, ctx);
    expect(back.failed).toBeFalsy();
    expect(await names(downloads)).toEqual(before);
  });
});

describe('a keep-tidy rule tidies a new file, then stops', () => {
  it('tidies a new invoice on its run, and does nothing after Stop', async () => {
    // The files are written now, and one changed in the last minute is left alone, so the clock starts from now.
    const start = Date.now();
    const rule = await createKeepTidy(downloads, [], home, start);
    expect((await readRules()).some((item) => item.id === rule.id)).toBe(true);
    await writeFile(path.join(downloads, 'Invoice 9999.pdf'), 'new invoice');
    const first = await runKeepTidy(rule, home, start + 15 * 60_000);
    expect(first.text).toBeTruthy();
    expect(await names(downloads)).not.toContain('Invoice 9999.pdf');
    expect(await stopKeepTidy(rule.id)).toBe(true);
    // Stopped rules stay listed, marked as stopped, so the owner can see what was turned off.
    expect((await readRules()).find((item) => item.id === rule.id)?.stopped).toBe(true);
    await writeFile(path.join(downloads, 'Invoice 9998.pdf'), 'later invoice');
    await runKeepTidyDue(home, start + 2 * 60 * 60_000);
    expect(await names(downloads)).toContain('Invoice 9998.pdf');
  });
});

describe('one folder watch', () => {
  it('is created, and is listed where the owner can stop it', async () => {
    const watch = await createWatch(TIC, { title: 'New invoices', source: { kind: 'folder', path: downloads, groups: ['invoices'] }, everyMinutes: 15 }, Date.parse('2026-12-31T09:00:00Z'));
    const listed = await listWatches(TIC);
    expect(listed.map((item) => item.id)).toContain(watch.id);
  });
});
