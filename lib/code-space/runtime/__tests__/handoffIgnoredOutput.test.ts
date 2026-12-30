import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addWorktree, handOffWorktree } from '../worktreeManager';

// A hand-over must keep a folder that holds ignored output the run made (git does not keep it), as the sweep does.
const NAMES = ['CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);
let dir: string;
let repo: string;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

beforeEach(() => {
  // Under the working folder: the path guard refuses writes in the system temp folder (/var on macOS).
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-handoff-ignored-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, '.gitignore'), 'local-data/\nnode_modules/\n');
  writeFileSync(path.join(repo, 'README.md'), '# repo\n');
  git(repo, ['add', '.gitignore', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'base']);
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a hand-over keeps a folder that holds ignored output', () => {
  it('keeps the folder and its ignored file when the helper also changed a tracked file', () => {
    const made = addWorktree(repo, 'helper-ign1');
    expect(made.ok).toBe(true);
    writeFileSync(path.join(made.path, 'README.md'), '# changed\n');
    mkdirSync(path.join(made.path, 'local-data'));
    writeFileSync(path.join(made.path, 'local-data', 'session.db'), 'run output\n');

    const handed = handOffWorktree(repo, 'helper-ign1', 'codoptic/helper-ign1', 'Helper: ignored output');

    expect(handed.branch).toBe('codoptic/helper-ign1');
    expect(existsSync(made.path)).toBe(true);
    expect(existsSync(path.join(made.path, 'local-data', 'session.db'))).toBe(true);
    expect(handed.problem).toContain('local-data/session.db');
    expect(handed.problem).toContain(`The folder is kept at ${made.path}`);
  });

  it('keeps the folder when the helper changed only ignored files, and says so', () => {
    const made = addWorktree(repo, 'helper-ign2');
    expect(made.ok).toBe(true);
    mkdirSync(path.join(made.path, 'local-data'));
    writeFileSync(path.join(made.path, 'local-data', 'results.db'), 'run output\n');

    const handed = handOffWorktree(repo, 'helper-ign2', 'codoptic/helper-ign2', 'Helper: ignored only');

    expect(handed.branch).toBeNull();
    expect(existsSync(path.join(made.path, 'local-data', 'results.db'))).toBe(true);
    expect(handed.problem).toContain('local-data/results.db');
    expect(handed.problem).toContain(`The folder is kept at ${made.path}`);
  });

  it('still removes the folder when its only ignored files are dependency links', () => {
    mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    const made = addWorktree(repo, 'helper-ign3');
    expect(made.ok).toBe(true);
    writeFileSync(path.join(made.path, 'README.md'), '# changed\n');

    const handed = handOffWorktree(repo, 'helper-ign3', 'codoptic/helper-ign3', 'Helper: deps only');

    expect(handed.branch).toBe('codoptic/helper-ign3');
    expect(handed.problem).toBeUndefined();
    expect(existsSync(made.path)).toBe(false);
  });
});
