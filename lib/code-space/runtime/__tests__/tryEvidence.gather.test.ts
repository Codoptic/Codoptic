import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chooseTry } from '../tryChooser';
import { worktreePath } from '../worktreeManager';
import { gatherEvidence, runWithTerminal, type GatherTry, type RunCommand } from '../tryEvidence';

/**
 * The real path: a temporary git repository, real worktrees, real `node` checks. Nothing is injected except the test
 * command for a test file, which is `node <file>`.
 */

let dir: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};

// The fault: value() should return 2. Try 0 fixes it and keeps add working, and adds helper.js. Try 1 fixes it but breaks
// add(2, 2) (a check that passed before). Try 2 changes a README and fixes nothing. Try 3 fixes it and keeps add working.
const KEEP_CHECK = `const { add } = require('./calc');\nif (add(2, 2) !== 4) process.exit(1);\nif (require('dep').ok !== true) process.exit(1);\n`;
const VALUE_CHECK = `if (require('./calc').value() !== 2) process.exit(1);\n`;

/** Makes a branch from the base commit with the given files, then returns to main. */
function branch(name: string, files: Record<string, string>) {
  git('checkout', '-q', '-b', name, 'main');
  for (const [file, text] of Object.entries(files)) write(file, text);
  git('add', '-A');
  git('commit', '-q', '-m', name);
  git('checkout', '-q', 'main');
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gather-')));
  repo = path.join(dir, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  write('calc.js', 'exports.add = (a, b) => a + b;\nexports.value = () => 1;\n');
  write('check-keep.js', KEEP_CHECK);
  write('check-value.js', VALUE_CHECK);
  write('.gitignore', 'node_modules/\n');
  // A project whose dependencies are installed: node_modules is a folder, ignored by git, linked into each copy.
  write('node_modules/dep/index.js', 'module.exports = { ok: true };\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  // Tries 0, 1 and 3 add tests/x.test.js with different content. A (try 0) passes only where helper.js exists, which only try 0
  // has. B (tries 1 and 3) passes wherever value() is 2 and fails the base.
  const A = `if (require('../calc').value() !== 2 || !require('fs').existsSync(require('path').join(__dirname, '..', 'helper.js'))) process.exit(1);\n`;
  const B = `if (require('../calc').value() !== 2) process.exit(1);\n`;
  branch('try0', { 'calc.js': 'exports.add = (a, b) => a + b;\nexports.value = () => 2;\n', 'helper.js': 'module.exports = 1;\n', 'tests/x.test.js': A });
  branch('try1', { 'calc.js': 'exports.add = (a, b) => a + b + (a === 2 && b === 2 ? 1 : 0);\nexports.value = () => 2;\n', 'tests/x.test.js': B });
  branch('try2', { 'README.md': 'notes\n' });
  branch('try3', { 'calc.js': 'exports.add = (a, b) => a + b;\nexports.value = () => 2;\n', 'tests/x.test.js': B });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tries(names: string[]): GatherTry[] {
  const base = git('rev-parse', 'HEAD').trim();
  return names.map((name, index) => ({
    index,
    done: true,
    branch: name,
    files: git('diff', '--name-only', base, name).trim().split('\n').filter(Boolean),
    changedLines: git('diff', '--numstat', base, name).trim().split('\n').length,
    verified: true,
    diff: git('diff', base, name),
  }));
}

const input = (id: string, names: string[], run?: RunCommand) => ({
  root: repo,
  id,
  base: git('rev-parse', 'HEAD').trim(),
  task: 'Fix value() so it returns 2, with helper.js',
  tries: tries(names),
  checks: [{ name: 'keep', command: 'node', args: ['check-keep.js'] }],
  reproduce: { name: 'value fault', command: 'node', args: ['check-value.js'] },
  testCommand: (file: string) => ({ name: file, command: 'node', args: [file] }),
  signal: new AbortController().signal,
  ...(run ? { run } : {}),
});

describe('gathering evidence from a real repository', () => {
  it('runs checks before and after, the reproduction, and the cross-tests, then removes every copy and keeps the right winner', async () => {
    const id = 'T1';
    const result = await gatherEvidence(input(id, ['try0', 'try1', 'try2', 'try3']));
    const byIndex = (index: number) => result.tries.find((item) => item.index === index)!;

    expect(byIndex(0).checks).toEqual([{ name: 'keep', before: true, after: true }]);
    expect(byIndex(0).reproduction).toBe('fixed');
    // Try 1's check that passed before now fails: a regression, and not a fix of anything.
    expect(byIndex(1).checks).toEqual([{ name: 'keep', before: true, after: false }]);
    expect(byIndex(1).reproduction).toBe('fixed');
    expect(byIndex(2).reproduction).toBe('still_fails');
    expect(byIndex(3).checks).toEqual([{ name: 'keep', before: true, after: true }]);
    expect(byIndex(3).reproduction).toBe('fixed');

    // Each author's test is run on each try's own code, and the other try's test is restored after each run.
    // Try 0's copy keeps its own A while B from try 1 runs; try 1's own B is not replaced by A.
    expect(result.tests.map((item) => [item.name, item.failsOnBase, [...item.passesOn].sort()])).toEqual([
      ['Try 1: tests/x.test.js', true, [0]],
      ['Try 2: tests/x.test.js', true, [0, 1, 3]],
      ['Try 4: tests/x.test.js', true, [0, 1, 3]],
    ]);

    // Every temporary copy is gone; only the project's own worktree is left.
    expect(git('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length).toBe(1);
    for (const name of [`compare-${id}-base`, `compare-${id}-eval-0`, `compare-${id}-eval-1`, `compare-${id}-eval-2`]) {
      expect(existsSync(worktreePath(repo, name))).toBe(false);
    }

    // The winner is the try that passes, and its change applies to the person's files.
    const choice = await chooseTry(result.tries, result.tests, { points: ['Fix value() so it returns 2'] });
    expect([0, 3]).toContain(choice.winner);
    // Try 1 breaks a check that passed before, which ranks it below try 2, which changes nothing useful.
    expect(choice.ranking.at(-1)!.index).toBe(1);
    const applies = spawnSync('git', ['apply', '--check'], { cwd: repo, input: tries([`try${choice.winner}`])[0]!.diff, encoding: 'utf8' });
    expect(applies.status).toBe(0);
    expect(git('status', '--porcelain')).toBe('');
  });

  it('records a check that could not run on the unchanged code with no result before, not as failing', async () => {
    const run: RunCommand = async (cmd, cwd, signal) => {
      if (cmd.name === 'keep' && cwd.includes('-base')) return null;
      return runWithTerminal(cmd, cwd, signal);
    };
    const result = await gatherEvidence(input('T2', ['try0'], run));
    expect(result.tries[0]!.checks).toEqual([{ name: 'keep', before: null, after: true }]);
  });

  it('runs no cross-tests when only one try can still win after the cheap checks', async () => {
    const seen: string[] = [];
    const run: RunCommand = async (cmd, cwd, signal) => {
      if (cmd.args.some((arg) => arg.endsWith('.test.js'))) seen.push(cmd.name);
      return runWithTerminal(cmd, cwd, signal);
    };
    // Try 1 breaks a check that passed before, so only try 0 can still win.
    const result = await gatherEvidence(input('T3', ['try0', 'try1'], run));
    expect(seen).toEqual([]);
    expect(result.tests).toEqual([]);
  });
});
