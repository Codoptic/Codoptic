import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKeepTidy, readRules, runKeepTidyDue, stopKeepTidy } from '../tidy/keepTidy';

const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;
let desktop: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-rules-home-'));
  dirs.push(home);
  downloads = path.join(home, 'Downloads');
  desktop = path.join(home, 'Desktop');
  await mkdir(downloads);
  await mkdir(desktop);
  process.env.CODOPTIC_STATE_DIR = await mkdtemp(path.join(os.tmpdir(), 'tic-rules-state-'));
  dirs.push(process.env.CODOPTIC_STATE_DIR);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function newFile(folder: string, name: string) {
  const full = path.join(folder, name);
  await writeFile(full, `bytes of ${name}`);
  await utimes(full, past, past);
}

describe('keep-tidy rules: one lock, and a Stop is never lost', () => {
  it('a Stop given during a run stops the rest of that run and is still there afterwards', async () => {
    const rule = await createKeepTidy(downloads, [], home, Date.parse('2026-01-02T00:00:00Z'));
    for (const name of ['invoice-1.pdf', 'invoice-2.pdf', 'invoice-3.pdf']) await newFile(downloads, name);
    const lines = await runKeepTidyDue(home, Date.parse('2026-01-03T00:00:00Z'), {
      afterStep: async () => {
        await stopKeepTidy(rule.id);
      },
    });
    expect(lines).toHaveLength(1);
    // Stopped after the first file: only that one was tidied, the other two stayed where they were.
    expect(lines[0]).toMatch(/Tidied 1 new files/);
    expect(await readFile(path.join(downloads, 'invoice-2.pdf'), 'utf8')).toBe('bytes of invoice-2.pdf');
    const saved = (await readRules()).find((item) => item.id === rule.id);
    expect(saved?.stopped).toBe(true);
    expect(saved?.lastRunAt).toBe(Date.parse('2026-01-03T00:00:00Z'));
  });

  it('a new rule made during a run is kept', async () => {
    const first = await createKeepTidy(downloads, [], home, Date.parse('2026-01-02T00:00:00Z'));
    await newFile(downloads, 'a.pdf');
    let second: string | undefined;
    await runKeepTidyDue(home, Date.parse('2026-01-03T00:00:00Z'), {
      afterStep: async () => {
        second ??= (await createKeepTidy(desktop, [], home, Date.parse('2026-01-03T00:00:00Z'))).id;
      },
    });
    await newFile(downloads, 'b.pdf');
    const ids = (await readRules()).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([first.id]));
    expect(second).toBeDefined();
    expect(ids).toContain(second);
  });

  it('an unreadable rules file is never replaced by an empty one', async () => {
    await createKeepTidy(downloads, [], home, Date.parse('2026-01-02T00:00:00Z'));
    const file = path.join(process.env.CODOPTIC_STATE_DIR!, 'tic', 'tidy', 'keep-tidy.json');
    await writeFile(file, '[{"id": "half-writt');
    const before = await readFile(file, 'utf8');
    await expect(runKeepTidyDue(home, Date.now())).rejects.toThrow(/damaged, so nothing was changed/);
    await expect(stopKeepTidy('anything')).rejects.toThrow(/damaged/);
    await expect(createKeepTidy(desktop, [], home, Date.now())).rejects.toThrow(/damaged/);
    expect(await readFile(file, 'utf8')).toBe(before);
  });
});
