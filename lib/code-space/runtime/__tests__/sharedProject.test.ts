import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { recordShellChanges, snapshotBeforeShell } from '../shellChanges';
import type { CodeAgentContext, LedgerEntry } from '../tools/context';
import { acquireWorkspaceLock, releaseWorkspaceLock, shareRunChanges, whileHoldingWorkspace } from '../workspaceLock';

it('lets two conversations work in one project, and credits each with its own files only', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'shared-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root });
  git('init', '-q');
  writeFileSync(path.join(root, 'theirs.txt'), 'start');
  git('add', '.');
  git('commit', '-qm', 'start');
  const mine = new Map<string, LedgerEntry>();
  const theirs = new Map<string, LedgerEntry>();
  acquireWorkspaceLock(root, 'run-mine');
  acquireWorkspaceLock(root, 'run-theirs');
  shareRunChanges(root, 'run-mine', mine);
  shareRunChanges(root, 'run-theirs', theirs);
  // Files are never put back under a run that is working.
  expect(await whileHoldingWorkspace(root, 'restore', async () => 1)).toBeNull();

  const ctx = { root, ledger: mine, editFailures: new Map(), emitRuntime: async () => undefined } as unknown as CodeAgentContext;
  const before = (await snapshotBeforeShell(ctx))!;
  // While my command runs, the other conversation edits a file and my command writes another.
  writeFileSync(path.join(root, 'theirs.txt'), 'their edit');
  theirs.set('theirs.txt', { beforeContent: 'start', afterContent: 'their edit', deleted: false, existedBefore: true });
  writeFileSync(path.join(root, 'mine.txt'), 'my output');
  expect((await recordShellChanges(ctx, before)).changed).toEqual(['mine.txt']);
  expect([...mine.keys()]).toEqual(['mine.txt']);

  releaseWorkspaceLock(root, 'run-mine');
  releaseWorkspaceLock(root, 'run-theirs');
  expect(await whileHoldingWorkspace(root, 'restore', async () => 1)).toEqual({ result: 1 });
});
