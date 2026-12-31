/**
 * A keep-tidy rule fails alone: its problem is said once, the rules after it still run, and a damaged rules file is said
 * once, not on every pass. Temporary folders only.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKeepTidy, keepTidyPass, rulesFile } from '../tidy/keepTidy';

const dirs: string[] = [];
let home: string;
// The files are written now, and one changed in the last minute is left alone, so the clock starts from now.
const T0 = Date.now();
const LATER = T0 + 31 * 60_000;
const gate = { paused: async () => false, quiet: async () => false };

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-rules-home-'));
  dirs.push(home);
  await mkdir(path.join(home, '.Trash'));
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-rules-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('a keep-tidy rule fails alone', () => {
  it('a gone folder is said once; the other rule still tidies; the rule is tried again at its next time', async () => {
    const gone = path.join(home, 'Gone');
    const alive = path.join(home, 'Alive');
    await mkdir(gone);
    await mkdir(alive);
    await createKeepTidy(gone, [], home, T0);
    await createKeepTidy(alive, [], home, T0);
    await rm(gone, { recursive: true, force: true });
    await writeFile(path.join(alive, 'Invoice 1.pdf'), 'invoice one');

    const first: string[] = [];
    await keepTidyPass(home, T0 + 15 * 60_000, gate, async (line) => { first.push(line); });
    expect(first.some((line) => /Keep-tidy for Gone could not run/.test(line))).toBe(true);
    expect(first.some((line) => /Tidied 1 new files in Alive/.test(line))).toBe(true);
    expect(await readdir(alive)).not.toContain('Invoice 1.pdf');

    // The next pass, at the normal time: the same problem is not said again.
    await writeFile(path.join(alive, 'Invoice 2.pdf'), 'invoice two');
    const second: string[] = [];
    await keepTidyPass(home, LATER, gate, async (line) => { second.push(line); });
    expect(second.some((line) => /Keep-tidy for Gone/.test(line))).toBe(false);
    expect(second.some((line) => /Tidied 1 new files in Alive/.test(line))).toBe(true);
  });

  it('a damaged rules file is said once, not on every pass, and nothing runs from it', async () => {
    await mkdir(path.dirname(rulesFile()), { recursive: true });
    await writeFile(rulesFile(), '{ this is not json');
    const seen: string[] = [];
    const report = async (line: string) => { seen.push(line); };
    await keepTidyPass(home, T0, gate, report);
    await keepTidyPass(home, LATER, gate, report);
    await keepTidyPass(home, LATER + 31 * 60_000, gate, report);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/damaged/);
  });
});
