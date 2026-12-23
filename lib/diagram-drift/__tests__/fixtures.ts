import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Runs git in a fixture repository with a fixed identity, so commits work on any machine. */
export function git(root: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
}

export function makeFolder(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'drift-plain-')));
  writeFiles(root, files);
  return root;
}

/** A repository with one commit. `parent` defaults to the temp folder; route tests pass the working folder, which the path guard allows. */
export function makeRepo(files: Record<string, string>, parent: string = os.tmpdir()): { root: string; commit: string } {
  const root = realpathSync(mkdtempSync(path.join(parent, parent === os.tmpdir() ? 'drift-git-' : '.tmp-drift-git-')));
  git(root, ['init', '-q']);
  writeFiles(root, files);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'initial']);
  return { root, commit: git(root, ['rev-parse', 'HEAD']) };
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}
