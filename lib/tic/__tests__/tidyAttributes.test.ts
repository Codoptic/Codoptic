/**
 * A copy keeps what Finder keeps: tags, comments and the resource fork, and the permissions. Tested with the same attribute names
 * Finder uses. macOS only. Made-up files in a temporary folder only.
 */
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const run = promisify(execFile);
const past = new Date('2026-01-01T00:00:00Z');
const NAMES = ['com.apple.metadata:_kMDItemUserTags', 'com.apple.metadata:kMDItemFinderComment', 'com.apple.ResourceFork'];
const VALUES: Record<string, string> = {
  'com.apple.metadata:_kMDItemUserTags': '62706c697374303000', // a made-up tag value, as hex
  'com.apple.metadata:kMDItemFinderComment': '636f6d6d656e74', // "comment"
  'com.apple.ResourceFork': '72657366',                       // "resf"
};
let home: string;
let state: string;
let downloads: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-attr-home-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-attr-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function setHex(file: string, name: string, hex: string): Promise<void> {
  await run('/usr/bin/xattr', ['-w', '-x', name, hex, file]);
}
/** The attribute's value as hex, or null when the file does not have it. */
async function hexOf(file: string, name: string): Promise<string | null> {
  const { stdout } = await run('/usr/bin/xattr', ['-p', '-x', name, file]).catch(() => ({ stdout: '' }));
  return stdout.trim() === '' ? null : stdout.replace(/\s+/g, '').toLowerCase();
}

describe.skipIf(process.platform !== 'darwin')('a copy keeps Finder tags, comments, the resource fork and permissions', () => {
  it('keeps every attribute and the mode after apply and after undo, on the copy route', async () => {
    const src = path.join(downloads, 'invoice-tagged.pdf');
    await writeFile(src, 'tagged invoice');
    await chmod(src, 0o640);
    await writeFile(path.join(downloads, 'invoice-plain.pdf'), 'plain invoice');
    for (const name of NAMES) await setHex(src, name, VALUES[name]!);
    // Dates are set last: setting an attribute can move the modified time, and a recent file is left alone by the planner.
    await utimes(src, past, past);
    await utimes(path.join(downloads, 'invoice-plain.pdf'), past, past);
    const { plan } = await planFolder(downloads, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const report = await applyPlan(plan.id, { copyOnly: true });
    expect(report.moved).toBe(2);
    const dst = path.join(downloads, 'Invoices and receipts', 'invoice-tagged.pdf');
    for (const name of NAMES) expect(await hexOf(dst, name), `${name} after apply`).toBe(VALUES[name]);
    expect((await stat(dst)).mode & 0o777).toBe(0o640);
    expect(await readFile(dst, 'utf8')).toBe('tagged invoice');

    const back = await undoRun(report.runId);
    expect(back.restored).toBe(2);
    for (const name of NAMES) expect(await hexOf(src, name), `${name} after undo`).toBe(VALUES[name]);
    expect(await readFile(src, 'utf8')).toBe('tagged invoice');
  });
});
