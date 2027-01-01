import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addWorktree, worktreePath } from '../../runtime/worktreeManager';
import { inThrowawayCopy } from '../throwawayCopy';
import { recordCopy, sweepLeftCopiesOnce } from '../copyLedger';
import { projectStateBase } from '../../projectStateDir';

// B11: a copy a crash leaves behind is removed at the next start, by the names the ledger recorded, and no others.

let root: string;
let stateDir: string;
const previous = process.env.CODOPTIC_STATE_DIR;
const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const ledgerPath = () => path.join(projectStateBase(), 'eval-copies', 'ledger.json');
const ledger = () => JSON.parse(readFileSync(ledgerPath(), 'utf8')) as unknown[];

beforeAll(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'eval-state-b11-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  root = mkdtempSync(path.join(os.tmpdir(), 'eval-project-b11-'));
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.email', 'test@example.invalid'], root);
  git(['config', 'user.name', 'Test'], root);
  writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'project'], root);
});

afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('B11: copies are recorded while they exist and removed at the next start', () => {
  it('a copy is in the ledger while it runs, and is taken out when it is removed', async () => {
    let seen: unknown[] = [];
    await inThrowawayCopy(root, async () => {
      seen = ledger();
    });
    expect(seen.length).toBe(1);
    expect(ledger()).toEqual([]);
  });

  it('after a crash, the next start removes the recorded copy and no other worktree', async () => {
    const crashed = 'eval-crash01';
    const other = 'keepme-01';
    expect(addWorktree(root, crashed).ok).toBe(true);
    expect(addWorktree(root, other).ok).toBe(true);
    await recordCopy({ kind: 'worktree', projectRoot: root, id: crashed });

    const removed = await sweepLeftCopiesOnce();
    expect(removed).toBe(1);
    expect(existsSync(worktreePath(root, crashed))).toBe(false);
    expect(existsSync(worktreePath(root, other))).toBe(true);
    expect(git(['worktree', 'list', '--porcelain'], root)).not.toContain(crashed);
    expect(git(['worktree', 'list', '--porcelain'], root)).toContain(other);
  });

  it('the sweep runs once per process', async () => {
    expect(await sweepLeftCopiesOnce()).toBe(0);
  });
});
