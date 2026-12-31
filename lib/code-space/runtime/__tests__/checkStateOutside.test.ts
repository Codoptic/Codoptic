import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeLedger } from '../checkCache';
import { runStateKey } from '../workingTreeStamp';

// A passing check is reused only while the project is as it was. An edit made outside this run (in the person's editor or
// another worktree) is not in the run's ledger, so it must still change the key.

let root: string;
const emptyLedger = new Map() as unknown as ChangeLedger;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'check-state-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=test', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;\n');
  git('add', 'a.ts');
  git('commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a passing check is not reused after an edit made outside the run', () => {
  it('gives the same key while nothing has changed', async () => {
    const first = await runStateKey(emptyLedger, root);
    const second = await runStateKey(emptyLedger, root);
    expect(second).toBe(first);
  });

  it('changes the key when a tracked file is edited outside the run', async () => {
    const before = await runStateKey(emptyLedger, root);
    writeFileSync(path.join(root, 'a.ts'), 'export const a = 2;\n');
    expect(await runStateKey(emptyLedger, root)).not.toBe(before);
  });

  it('changes the key when a new file appears outside the run', async () => {
    const before = await runStateKey(emptyLedger, root);
    writeFileSync(path.join(root, 'b.ts'), 'export const b = 1;\n');
    expect(await runStateKey(emptyLedger, root)).not.toBe(before);
  });

  it('changes the key when a file inside a new folder is edited outside the run', async () => {
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'src', 'c.ts'), 'export const c = 1;\n');
    const before = await runStateKey(emptyLedger, root);
    writeFileSync(path.join(root, 'src', 'c.ts'), 'export const c = 2;\n');
    expect(await runStateKey(emptyLedger, root)).not.toBe(before);
  });
});
