/**
 * Fixture helpers shared by the outcome bench and the live probes: build a task's repository, and list what a run changed.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BenchTask } from './tasks';

export function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid' } });
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export function createTaskFixture(task: BenchTask, root: string): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  writeFiles(root, task.files);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Initial commit']);
  for (const commit of task.history ?? []) {
    writeFiles(root, commit.files);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', commit.message]);
  }
}

/** Files changed relative to the fixture's last commit, ignoring the agent's own bookkeeping. */
export function changedFiles(root: string): string[] {
  return git(root, ['status', '--porcelain', '--untracked-files=all'])
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter((file) => file && !file.startsWith('.codoptic') && !/^(STATUS|DECISIONS|PLAN)\.md$/.test(file) && !file.includes('__pycache__'));
}
