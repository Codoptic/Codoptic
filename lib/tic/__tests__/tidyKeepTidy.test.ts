import { mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide } from '../policy';
import { undoRun } from '../tidy/apply';
import { createKeepTidy, digestOf, readRules, runKeepTidy, runKeepTidyDue, stopKeepTidy } from '../tidy/keepTidy';
import { tidyTools } from '../tidy/tools';
import type { ToolContext } from '../tool';

const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;
let other: string;
const ctx: ToolContext = { ticId: 'tic_test', via: 'phone' };

async function put(dir: string, name: string, content = name, when: Date = past): Promise<void> {
  await writeFile(path.join(dir, name), content);
  await utimes(path.join(dir, name), when, when);
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-keep-home-'));
  dirs.push(home);
  downloads = path.join(home, 'Downloads');
  other = path.join(home, 'Other');
  await mkdir(downloads);
  await mkdir(other);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-keep-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  await put(downloads, 'old-invoice.pdf');
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const now = () => Date.now();

describe('keep it tidy', () => {
  it('sorts only the files that arrive after the yes, and leaves what was already there', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    expect(rule.baseline).toEqual(['old-invoice.pdf']);
    await put(downloads, 'new-invoice.pdf', 'new');
    const result = await runKeepTidy(rule, home, now());
    expect(result.text).toMatch(/Tidied 1 new files/);
    expect(await readdir(downloads)).toEqual(expect.arrayContaining(['old-invoice.pdf', 'Invoices and receipts']));
    expect(await readdir(path.join(downloads, 'Invoices and receipts'))).toEqual(['new-invoice.pdf']);
    expect(result.runId).toBeTruthy();
  });

  it('says so in one line when nothing is new', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    expect((await runKeepTidy(rule, home, now())).text).toBe('Nothing new to tidy in Downloads.');
  });

  it('each run can be undone', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    await put(downloads, 'new-invoice.pdf', 'new');
    const result = await runKeepTidy(rule, home, now());
    const undone = await undoRun(result.runId);
    expect(undone.restored).toBe(1);
    expect(await readdir(downloads)).toEqual(expect.arrayContaining(['new-invoice.pdf']));
  });

  it('never reaches another folder: a link to it is not followed, and its files are not touched', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    await symlink(other, path.join(downloads, 'to-other'));
    await put(other, 'elsewhere-invoice.pdf', 'elsewhere');
    await put(downloads, 'new-invoice.pdf', 'new');
    await runKeepTidy(rule, home, now());
    expect(await readdir(other)).toEqual(['elsewhere-invoice.pdf']);
  });

  it('refuses to run when the folder or the groups left out no longer match the yes', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    const changed = { ...rule, leaveOut: ['Photos'] };
    expect(digestOf(changed.root, changed.leaveOut)).not.toBe(rule.digest);
    // The rule fails alone: runKeepTidyDue reports this once, and nothing is moved.
    await expect(runKeepTidy(changed, home, now())).rejects.toThrow(/no longer matches what was approved/);
  });

  it('does nothing once stopped, and the files it sorted stay where they are', async () => {
    const rule = await createKeepTidy(downloads, [], home, now());
    expect(await stopKeepTidy(rule.id)).toBe(true);
    await put(downloads, 'new-invoice.pdf', 'new');
    expect(await runKeepTidy((await readRules())[0]!, home, now())).toEqual({ text: 'Keep-tidy for Downloads is stopped.' });
    expect(await readdir(downloads)).toContain('new-invoice.pdf');
  });

  it('the scheduled run covers each live rule and nothing else', async () => {
    await createKeepTidy(downloads, [], home, now());
    await put(downloads, 'new-invoice.pdf', 'new');
    const lines = await runKeepTidyDue(home, now());
    expect(lines).toEqual([expect.stringMatching(/Tidied 1 new files in Downloads/)]);
  });

  it('the yes to keep a folder tidy asks once, and does not let tidy_apply run unasked', async () => {
    const keep = tidyTools({ home }).find((tool) => tool.spec.name === 'tidy_keep_tidy')!;
    const action = await keep.assess!({ folder: 'Downloads' }, { private: false });
    expect(action.kind).toBe('move');
    expect(action.preview).toMatch(/inside that folder only/);
    // A standing rule for one folder does not lift the ask on any other plan.
    const verdict = decide({ tool: 'tidy_apply', kind: 'move', input: { plan: 'abcdef12' } }, { private: false, untrusted: false }, [], [{ scope: { kind: 'move' }, effect: 'allow' } as never]);
    expect(verdict.verdict).toBe('ask');
    const tool = tidyTools({ home }).find((item) => item.spec.name === 'tidy_keep_tidy')!;
    const outcome = await tool.run({ folder: 'Downloads' }, ctx);
    expect(outcome.failed).toBeFalsy();
    expect(await readRules()).toHaveLength(1);
  });
});
