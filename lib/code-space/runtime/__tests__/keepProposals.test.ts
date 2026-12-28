// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { keepProposals, proposalsToRevert, wasOnlyProposed } from '../keepProposals';
import type { PendingValidationRecord } from '../pendingValidation';

let root = '';
beforeEach(() => {
  root = mkdtempSync(path.join(process.cwd(), '.tmp-keep-'));
  writeFileSync(path.join(root, 'quote.js'), 'old\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const record = (): PendingValidationRecord => ({
  runId: 'run:keep', sessionId: 's', projectRoot: root, projectName: 'p', prompt: '', instructionPaths: [], isGit: false, unifiedDiff: '', createdAt: 1, proposed: true,
  files: [
    { path: 'quote.js', beforeContent: 'old\n', afterContent: 'new\n', deleted: false, existedBefore: true },
    { path: 'quote.test.js', beforeContent: '', afterContent: 'test\n', deleted: false, existedBefore: false },
  ],
});

it('writes the proposals before anything is checked, with a way back', async () => {
  const kept = await keepProposals(record(), []);
  expect(kept.ok && kept.files.map((file) => file.path)).toEqual(['quote.js', 'quote.test.js']);
  expect([read('quote.js'), read('quote.test.js')]).toEqual(['new\n', 'test\n']);
  expect(kept.ok && kept.checkpoint?.files).toHaveLength(2);
});

it('leaves out a file that was turned down, and takes one that was kept by itself as it is', async () => {
  writeFileSync(path.join(root, 'quote.test.js'), 'only part of it\n');
  const kept = await keepProposals(record(), ['quote.js', 'quote.test.js']);
  expect(kept.ok && kept.files.map((file) => file.path)).toEqual(['quote.test.js']);
  expect([read('quote.js'), read('quote.test.js')]).toEqual(['old\n', 'only part of it\n']);
});

it('writes nothing when a file changed since, and names it', async () => {
  writeFileSync(path.join(root, 'quote.js'), 'mine\n');
  const kept = await keepProposals(record(), []);
  expect(!kept.ok && kept.reason).toContain('quote.js changed after');
  expect(read('quote.js')).toBe('mine\n');
  expect(existsSync(path.join(root, 'quote.test.js'))).toBe(false);
});

it('writes the rest of a file after one hunk was kept, and undoes that hunk with the rest', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const before = `${lines.join('\n')}\n`;
  const after = before.replace('line 3\n', 'three\n').replace('line 30\n', 'thirty\n');
  const keptOne = before.replace('line 30\n', 'thirty\n');
  writeFileSync(path.join(root, 'quote.js'), keptOne);
  const pending: PendingValidationRecord = {
    runId: 'run:keep', sessionId: 's', projectRoot: root, projectName: 'p', prompt: '', instructionPaths: [], isGit: false, unifiedDiff: '', createdAt: 1, proposed: true,
    files: [{ path: 'quote.js', beforeContent: before, afterContent: after, deleted: false, existedBefore: true, hunkStatus: { 'hunk:1': 'accepted' } }],
  };
  const kept = await keepProposals(pending, []);
  expect(kept.ok).toBe(true);
  expect(read('quote.js')).toBe(after);
  writeFileSync(path.join(root, 'quote.js'), keptOne);
  const { revert, left } = await proposalsToRevert(pending);
  expect([revert.map((file) => file.path), left]).toEqual([['quote.js'], []]);
});

it('undoes only what holds the proposed text, never an edit made since', async () => {
  writeFileSync(path.join(root, 'quote.js'), 'mine\n');
  writeFileSync(path.join(root, 'quote.test.js'), 'test\n');
  const { revert, left } = await proposalsToRevert(record());
  expect([revert.map((file) => file.path), left]).toEqual([['quote.test.js'], ['quote.js']]);
});

it('tells a proposal from written changes in records saved before they were marked', async () => {
  const old = { ...record(), proposed: undefined };
  expect(await wasOnlyProposed(old)).toBe(true);
  writeFileSync(path.join(root, 'quote.js'), 'new\n');
  expect(await wasOnlyProposed(old)).toBe(false);
});
