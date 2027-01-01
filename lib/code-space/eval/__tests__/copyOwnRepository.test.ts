// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inThrowawayCopy } from '../throwawayCopy';

// Point 1a: the copy is a repository of its own, not a worktree of the project. Its commands cannot reach the project's history,
// branches or objects, and the saved examples are in neither its files nor its history (B7).

const SECRET = 'SECRET-ANSWER-1A';
let root: string;
let state: string;
let previousState: string | undefined;

const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const tryGit = (args: string[], cwd: string) => {
  try {
    return { ok: true, out: git(args, cwd) };
  } catch {
    return { ok: false, out: '' };
  }
};

/** Git state of a repository that a comparison must not change. */
function repoState(dir: string): string {
  const objects = execFileSync('find', ['.git/objects', '-type', 'f'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').length;
  return JSON.stringify({
    status: git(['status', '--porcelain'], dir),
    refs: git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
    objects,
  });
}

beforeAll(() => {
  previousState = process.env.CODOPTIC_STATE_DIR;
  state = mkdtempSync(path.join(os.tmpdir(), 'own-repo-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  root = mkdtempSync(path.join(os.tmpdir(), 'own-repo-project-'));
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.email', 'test@example.invalid'], root);
  git(['config', 'user.name', 'Test'], root);
  writeFileSync(path.join(root, 'README.md'), 'a project\n');
  mkdirSync(path.join(root, '.codoptic', 'evals', 'agent-x'), { recursive: true });
  writeFileSync(path.join(root, '.codoptic', 'evals', 'agent-x', 'case-1.json'), `{"expected":"${SECRET}"}\n`);
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'project'], root);
  writeFileSync(path.join(root, 'README.md'), 'the person is editing\n');
});

afterAll(() => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe('point 1a: the comparison copy is a repository of its own', () => {
  it('its .git is a folder of its own, with one commit and no link back to the project', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(statSync(path.join(dir, '.git')).isDirectory()).toBe(true);
      expect(git(['rev-list', '--count', '--all'], dir).trim()).toBe('1');
      expect(git(['worktree', 'list', '--porcelain'], dir).split('\n').filter((line) => line.startsWith('worktree ')).length).toBe(1);
      expect(git(['remote'], dir).trim()).toBe('');
    });
  });

  it('the saved examples are in neither the files nor the history of the copy', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(existsSync(path.join(dir, '.codoptic', 'evals'))).toBe(false);
      expect(tryGit(['show', 'HEAD:.codoptic/evals/agent-x/case-1.json'], dir).ok).toBe(false);
      expect(git(['log', '--all', '-p'], dir)).not.toContain(SECRET);
      expect(tryGit(['grep', '-q', SECRET], dir).ok).toBe(false);
    });
  });

  it('a change made in the copy leaves the project repository exactly as it was', async () => {
    const before = repoState(root);
    await inThrowawayCopy(root, async (dir) => {
      writeFileSync(path.join(dir, 'README.md'), 'changed in the copy\n');
      writeFileSync(path.join(dir, 'new.txt'), 'new\n');
      git(['add', '-A'], dir);
      git(['-c', 'user.name=Copy', '-c', 'user.email=copy@example.invalid', 'commit', '-q', '-m', 'copy work'], dir);
      expect(git(['rev-list', '--count', 'HEAD'], dir).trim()).toBe('2');
    });
    expect(repoState(root)).toBe(before);
    expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('the person is editing\n');
  });

  it('with the person\'s unsaved changes included, the copy carries their tracked edit, and the project keeps it too', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('the person is editing\n');
    }, { withUnsaved: true });
    await inThrowawayCopy(root, async (dir) => {
      expect(readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('a project\n');
    });
    expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('the person is editing\n');
  });
});
