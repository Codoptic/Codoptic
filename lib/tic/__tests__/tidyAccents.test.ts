/**
 * Two names that differ only by accent form: the precomposed "café" and the decomposed "cafe" plus a combining accent. On an APFS
 * volume they cannot share a folder, so this puts them in two folders that are planned into the same place. Each must keep its own
 * bytes and its own exact name after apply and after undo. Made-up files in a temporary folder only.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const past = new Date('2026-01-01T00:00:00Z');
const COMPOSED = 'invoice-caf\u00e9.pdf';
const DECOMPOSED = 'invoice-cafe\u0301.pdf';
let home: string;
let state: string;
let downloads: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-accent-home-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-accent-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  await mkdir(path.join(downloads, 'Old'));
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Every file under the folder: its path (as hex of its exact code points, so no normalising) and its bytes. */
async function tree(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const next = path.join(rel, entry.name);
    if (entry.isDirectory()) Object.assign(out, await tree(dir, next));
    else if (entry.isFile()) out[Buffer.from(next).toString('hex')] = await readFile(path.join(dir, next), 'utf8');
  }
  return out;
}
const keyOf = (rel: string) => Buffer.from(rel).toString('hex');

describe('accent forms side by side', () => {
  it('each name keeps its own bytes and exact spelling after apply and after undo', async () => {
    // The two names cannot share one folder on APFS, so each sits in its own folder.
    await mkdir(path.join(downloads, 'Composed'));
    await mkdir(path.join(downloads, 'Decomposed'));
    await writeFile(path.join(downloads, 'Composed', COMPOSED), 'composed bytes');
    await utimes(path.join(downloads, 'Composed', COMPOSED), past, past);
    await writeFile(path.join(downloads, 'Decomposed', DECOMPOSED), 'decomposed bytes');
    await utimes(path.join(downloads, 'Decomposed', DECOMPOSED), past, past);
    const { plan } = await planFolder(downloads, { now: Date.now(), home, hash: true, depth: 1 });
    await savePlan(plan);

    const report = await applyPlan(plan.id, {});
    expect(report.skipped).toEqual([]);
    const after = await tree(downloads);
    expect(Object.values(after).sort()).toEqual(['composed bytes', 'decomposed bytes']);
    // Each name is still exactly what it was: the composed one is precomposed, the other is decomposed.
    const keys = Object.keys(after).map((key) => Buffer.from(key, 'hex').toString('utf8'));
    expect(keys.some((name) => name.endsWith(COMPOSED))).toBe(true);
    expect(keys.some((name) => name.endsWith(DECOMPOSED))).toBe(true);

    await undoRun(report.runId);
    const back = await tree(downloads);
    expect(back[keyOf(path.join('Composed', COMPOSED))]).toBe('composed bytes');
    expect(back[keyOf(path.join('Decomposed', DECOMPOSED))]).toBe('decomposed bytes');
    expect(Object.keys(back)).toHaveLength(2);
  });
});
