/**
 * A real Finder tag on a file: the tag is a binary plist in the com.apple.metadata:_kMDItemUserTags attribute. It must survive a
 * move and an undo on this volume, byte for byte. Made-up file in a temporary folder only. macOS only.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { runOfPlan, savePlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const run = promisify(execFile);
const ATTR = 'com.apple.metadata:_kMDItemUserTags';
const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];

afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The attribute as hex, lower case, or '' when absent. */
async function tagHex(file: string): Promise<string> {
  const out = await run('/usr/bin/xattr', ['-px', ATTR, file]).then((r) => r.stdout, () => '');
  return out.replace(/\s+/g, '').toLowerCase();
}

/** A binary plist holding one Finder tag named Invoices, set on the file the way Finder stores it. */
async function setTag(file: string, scratch: string): Promise<string> {
  const xml = path.join(scratch, 'tag.xml');
  const bin = path.join(scratch, 'tag.bplist');
  await writeFile(xml, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><array><string>Invoices\n2</string></array></plist>\n');
  await run('/usr/bin/plutil', ['-convert', 'binary1', '-o', bin, xml]);
  const hex = (await readFile(bin)).toString('hex');
  await run('/usr/bin/xattr', ['-wx', ATTR, hex, file]);
  return tagHex(file);
}

describe('a real Finder tag', () => {
  it.skipIf(process.platform !== 'darwin')('survives a move and an undo, byte for byte', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tic-tag-home-'));
    dirs.push(home);
    const state = await mkdtemp(path.join(os.tmpdir(), 'tic-tag-state-'));
    dirs.push(state);
    process.env.CODOPTIC_STATE_DIR = state;
    const root = path.join(home, 'Downloads');
    await mkdir(root);
    const file = path.join(root, 'invoice-tagged.pdf');
    await writeFile(file, 'tagged invoice');
    await utimes(file, past, past);
    const before = await setTag(file, state);
    expect(before.length).toBeGreaterThan(0);
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);
    const report = await applyPlan(plan.id);
    expect(report.skipped).toEqual([]);
    const runId = (await runOfPlan(plan.id))!;
    const moved = path.join(root, plan.moves[0]!.to);
    expect(await tagHex(moved)).toBe(before);
    await undoRun(runId);
    expect(await tagHex(file)).toBe(before);
  });
});
