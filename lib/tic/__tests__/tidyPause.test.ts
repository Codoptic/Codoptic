/**
 * Pause on a keep-tidy rule: a pause given during a run stops it the way Stop does, and the scheduler does not run a paused rule.
 * Made-up files in a temporary folder only.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKeepTidy, readRules, runKeepTidy, runKeepTidyDue, setKeepTidyPaused } from '../tidy/keepTidy';

const past = new Date('2026-01-01T00:00:00Z');
let home: string;
let state: string;
let downloads: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-pause-home-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-pause-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The rule is made first, so these files are new to it. */
async function newInvoices(count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    const file = path.join(downloads, `invoice-${i}.pdf`);
    await writeFile(file, `invoice ${i}`);
    await utimes(file, past, past);
  }
}

describe('pausing a keep-tidy rule', () => {
  it('a pause given during a run stops it before the next file, as Stop does', async () => {
    const now = Date.now();
    const rule = await createKeepTidy(downloads, [], home, now);
    await newInvoices(5);
    const text = await runKeepTidy(rule, home, now, {
      afterStep: async (done) => {
        if (done === 1) await setKeepTidyPaused(rule.id, true);
      },
    });
    expect(text.text).toMatch(/Tidied 1 new files/);
    const left = (await readdir(downloads)).filter((name) => name.startsWith('invoice-'));
    expect(left).toHaveLength(4);
  });

  it('the scheduler does not run a paused rule, even when it is due', async () => {
    const now = Date.now();
    const rule = await createKeepTidy(downloads, [], home, now);
    await newInvoices(3);
    await setKeepTidyPaused(rule.id, true);
    const lines = await runKeepTidyDue(home, now + 60 * 60_000);
    expect(lines).toEqual([]);
    expect((await readdir(downloads)).filter((name) => name.startsWith('invoice-'))).toHaveLength(3);
    expect((await readRules()).find((item) => item.id === rule.id)?.lastRunAt).toBeUndefined();
  });

  it('the scheduler runs the rule again once it is resumed', async () => {
    const now = Date.now();
    const rule = await createKeepTidy(downloads, [], home, now);
    await newInvoices(2);
    await setKeepTidyPaused(rule.id, true);
    await setKeepTidyPaused(rule.id, false);
    const lines = await runKeepTidyDue(home, now + 60 * 60_000);
    expect(lines.join(' ')).toMatch(/Tidied 2 new files/);
  });
});
