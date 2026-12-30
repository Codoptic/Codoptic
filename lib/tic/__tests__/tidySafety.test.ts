/**
 * Safety tests for the tidy-up: a name that appears where Tic is about to move a file keeps its bytes, and the original stays.
 * Everything is in a temporary home with made-up files.
 */
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, type ApplyHooks } from '../tidy/apply';
import { loadPlan } from '../tidy/journal';
import { tidyTools } from '../tidy/tools';
import type { TicTool } from '../tool';

const past = new Date('2026-01-01T00:00:00Z');
const ctx = { ticId: 'tic_safety', via: 'phone' as const };
const dirs: string[] = [];
let home: string;
let downloads: string;

const tool = (name: string): TicTool => tidyTools({ home }).find((item) => item.spec.name === name)!;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-safety-home-'));
  dirs.push(home);
  await mkdir(path.join(home, '.Trash'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-safety-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function planOne(name: string, bytes: string): Promise<{ id: string; src: string }> {
  const src = path.join(downloads, name);
  await writeFile(src, bytes);
  await utimes(src, past, past);
  const planned = await tool('tidy_plan').run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
  const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1] ?? '';
  return { id, src };
}

describe('a name that appears where a file is going is never taken', () => {
  for (const copyOnly of [false, true]) {
    it(`keeps the bytes of the file that appeared (${copyOnly ? 'copy' : 'link'} route)`, async () => {
      const original = 'the invoice body '.repeat(30);
      const { id, src } = await planOne('Invoice 1.pdf', original);
      const plan = await loadPlan(id);
      const move = plan!.moves[0]!;
      const dst = move.toAbsolute ?? path.join(plan!.root, move.to);
      // Between the check and the move, the person writes a file at the destination.
      const hooks: ApplyHooks & { beforeMove?: (index: number, where: string) => Promise<void> } = {
        copyOnly,
        beforeMove: async (index, where) => {
          if (index !== 0) return;
          await mkdir(path.dirname(where), { recursive: true });
          await writeFile(where, 'THE PERSON WROTE THIS');
        },
      };
      const report = await applyPlan(id, hooks);
      expect(await readFile(dst, 'utf8')).toBe('THE PERSON WROTE THIS');
      expect(await readFile(src, 'utf8')).toBe(original);
      expect(report.moved).toBe(0);
      expect(report.skipped.map((item) => item.why).join(' ')).toMatch(/with that name is now in the folder/);
    });
  }
});

describe('a step that goes wrong is recorded, and the run ends', () => {
  it('a folder that appears where a folder is going is not replaced; the run ends', async () => {
    const src = path.join(downloads, 'Screenshots');
    await mkdir(src);
    await writeFile(path.join(src, 'Screenshot 2026-01-01 at 10.00.00.png'), 'a screenshot');
    await utimes(path.join(src, 'Screenshot 2026-01-01 at 10.00.00.png'), past, past);
    await utimes(src, past, past);
    const planned = await tool('tidy_plan').run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
    const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1] ?? '';
    const plan = await loadPlan(id);
    const folderMove = plan!.moves.find((item) => item.isDir);
    expect(folderMove).toBeDefined();
    const target = folderMove!.toAbsolute ?? path.join(plan!.root, folderMove!.to);
    // An empty folder appears at the target between the check and the rename: it must not be replaced.
    const report = await applyPlan(id, {
      beforeMove: async (index, where) => {
        if (where === target) await mkdir(where, { recursive: true });
        void index;
      },
    });
    expect((await readFile(path.join(src, 'Screenshot 2026-01-01 at 10.00.00.png'), 'utf8'))).toBe('a screenshot');
    expect(report.skipped.some((item) => item.name === folderMove!.from)).toBe(true);
    expect(report.skipped.map((item) => item.why).join(' ')).toMatch(/macOS would not let Tic move it \(EEXIST\)|with that name is now in the folder/);
  });

  it('a name blocked by a file ends as a skip with its reason, and the run is not left applying', async () => {
    const { id } = await planOne('Invoice 2.pdf', 'invoice two');
    const plan = await loadPlan(id);
    const move = plan!.moves[0]!;
    // A plain file takes the folder name the move needs.
    const folder = path.join(plan!.root, path.dirname(move.to));
    if (path.dirname(move.to) !== '.') await writeFile(folder, 'not a folder');
    const report = await applyPlan(id, {});
    expect(report.moved).toBe(0);
    expect(report.skipped.length).toBeGreaterThan(0);
    const meta = await import('../tidy/journal').then((mod) => mod.readMeta(report.runId));
    expect(meta?.status).not.toBe('applying');
  });
});

describe('a save to the original between the compare and the unlink is kept', () => {
  for (const copyOnly of [false, true]) {
    it(`keeps the saved bytes and takes back the copy (${copyOnly ? 'copy' : 'link'} route)`, async () => {
      const { id, src } = await planOne('Invoice 3.pdf', 'the original invoice');
      const report = await applyPlan(id, {
        copyOnly,
        afterLink: async () => {
          await writeFile(src, 'SAVED WHILE THE MOVE WAS RUNNING');
        },
      });
      expect(await readFile(src, 'utf8')).toBe('SAVED WHILE THE MOVE WAS RUNNING');
      expect(report.moved).toBe(0);
      const names = await readdir(downloads);
      expect(names.filter((name) => name.includes('Invoice 3')).sort()).toEqual(['Invoice 3.pdf']);
      if (copyOnly) {
        // A separate copy holds the old bytes, which exist nowhere else once the original is saved over: it is kept and named.
        expect(report.skipped.map((item) => item.why).join(' ')).toMatch(/Changed while it was being copied, and Tic could not take its copy back/);
        expect(await readFile(path.join(downloads, 'Invoices and receipts', 'Invoice 3.pdf'), 'utf8')).toBe('the original invoice');
      } else {
        // A hard link shares the original's bytes, so the save reached both names and the extra name is taken back.
        expect(report.skipped.map((item) => item.why).join(' ')).toMatch(/Changed while it was being copied, so it stays where it is/);
      }
    });
  }
});

describe.skipIf(process.platform !== 'darwin')('a copy keeps what the file has', () => {
  it('keeps the permissions, the dates and the extended attributes, and leaves no half copy', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const { id, src } = await planOne('Invoice 4.pdf', 'copied with its tags');
    await chmod(src, 0o640);
    await run('xattr', ['-w', 'com.codoptic.test', 'kept', src]);
    const plan = await loadPlan(id);
    const move = plan!.moves[0]!;
    const dst = move.toAbsolute ?? path.join(plan!.root, move.to);
    const before = await lstat(src);
    const report = await applyPlan(id, { copyOnly: true });
    expect(report.moved).toBe(1);
    const after = await lstat(dst);
    expect(after.mode & 0o777).toBe(0o640);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    const { stdout } = await run('xattr', ['-p', 'com.codoptic.test', dst]);
    expect(stdout.trim()).toBe('kept');
    const folderNames = await readdir(path.dirname(dst));
    expect(folderNames.filter((name) => name.startsWith('.tic-copy-'))).toEqual([]);
  });
});
