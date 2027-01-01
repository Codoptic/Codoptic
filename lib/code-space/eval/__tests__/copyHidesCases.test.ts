import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inThrowawayCopy } from '../throwawayCopy';

// B7: the expected answers are committed with the project (.codoptic/evals/). A comparison's throwaway copy must not show them:
// they are not on disk in the copy, and plain git status and git diff show nothing about them. `git show HEAD:` still reaches a
// committed file, which the report says (it is not hidden by a worktree).

let root: string;
let stateDir: string;
const previousState = process.env.CODOPTIC_STATE_DIR;

const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });

beforeAll(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'eval-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  root = mkdtempSync(path.join(os.tmpdir(), 'eval-project-'));
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.email', 'test@example.invalid'], root);
  git(['config', 'user.name', 'Test'], root);
  writeFileSync(path.join(root, 'README.md'), 'a project\n');
  mkdirSync(path.join(root, '.codoptic', 'evals', 'agent-x'), { recursive: true });
  writeFileSync(path.join(root, '.codoptic', 'evals', 'agent-x', 'case-1.json'), '{"expected":"SECRET-ANSWER"}\n');
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'project'], root);
});

afterAll(() => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('B7: a comparison copy does not show the expected answers', () => {
  it('the case folder is not on disk in the copy, and git status and diff show nothing about it', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(existsSync(path.join(dir, '.codoptic', 'evals', 'agent-x', 'case-1.json'))).toBe(false);
      expect(existsSync(path.join(dir, 'README.md'))).toBe(true);
      expect(git(['status', '--porcelain'], dir).trim()).toBe('');
      expect(git(['diff', 'HEAD'], dir).trim()).toBe('');
      expect(git(['diff'], dir).trim()).toBe('');
    });
  });

  it('the project itself keeps its case folder', async () => {
    await inThrowawayCopy(root, async () => undefined);
    expect(readFileSync(path.join(root, '.codoptic', 'evals', 'agent-x', 'case-1.json'), 'utf8')).toContain('SECRET-ANSWER');
    expect(git(['status', '--porcelain'], root).trim()).toBe('');
  });
});
