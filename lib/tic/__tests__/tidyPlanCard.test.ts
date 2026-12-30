/**
 * The plan the person reads: no plan number, no words meant for the model, no zero counts, and two choices. The plan number
 * reaches the model only in the tool's own result, which the chat does not show. Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tidyTools } from '../tidy/tools';
import type { TicTool, ToolContext } from '../tool';

const ctx: ToolContext = { ticId: 'tic_test', via: 'phone' };
const past = new Date('2026-01-01T00:00:00Z');
let home: string;
let stateDir: string;
const dirs: string[] = [];

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-plancard-home-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-plancard-state-'));
  dirs.push(home, stateDir);
  process.env.CODOPTIC_STATE_DIR = stateDir;
  const downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  for (const name of ['Invoice 1.pdf', 'Invoice 2.pdf', 'Notes.txt']) {
    await writeFile(path.join(downloads, name), name);
    await utimes(path.join(downloads, name), past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const byName = (name: string): TicTool => {
  const found = tidyTools({ home }).find((tool) => tool.spec.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

describe('the plan the person reads', () => {
  it('offers exactly two choices, Tidy up Downloads (the folder the button names) and Change something', async () => {
    const outcome = await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    expect(outcome.choices).toEqual({ options: ['Tidy up Downloads', 'Change something'], multi: false });
  });

  it('shows no plan number and no words meant for the model, and Tidy up applies the plan just made', async () => {
    const outcome = await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    expect(outcome.text).not.toMatch(/Plan [0-9a-f]{8}/);
    expect(outcome.text).not.toMatch(/model|tidy_apply|never shown/i);
    const applied = await byName('tidy_apply').run({}, ctx);
    expect(applied.failed).toBeFalsy();
    expect(applied.text).toMatch(/Tidied 3 files/);
  });

  it('does nothing when Tidy up is pressed a second time for a plan already applied', async () => {
    await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    await byName('tidy_apply').run({}, ctx);
    const again = await byName('tidy_apply').run({}, ctx);
    expect(again.text).toBe('That tidy-up is already done, so nothing was moved.');
    expect(again.choices).toBeUndefined();
    expect(await readdir(path.join(home, 'Downloads'))).not.toContain('Invoice 1.pdf');
  });

  it('leaves out counts that are zero', async () => {
    const outcome = await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const shown = outcome.text.split('\n\nFor the model')[0] ?? '';
    expect(shown).not.toMatch(/\b0 (duplicates|renamed|left alone)\b/);
    expect(shown).toMatch(/3 to move/);
  });
});
