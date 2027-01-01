import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inThrowawayCopy } from '../throwawayCopy';
import { unsavedChanges } from '../unsaved';

// B8: the copy is the last commit. Unsaved changes are named beside the button, and when the person ticks "include", the tracked
// part is applied to the copy. Without the tick the copy is the commit, as before.

let root: string;
let stateDir: string;
const previous = process.env.CODOPTIC_STATE_DIR;
const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });

beforeAll(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'eval-state-b8-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  root = mkdtempSync(path.join(os.tmpdir(), 'eval-project-b8-'));
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.email', 'test@example.invalid'], root);
  git(['config', 'user.name', 'Test'], root);
  writeFileSync(path.join(root, 'notes.md'), 'committed line\n');
  mkdirSync(path.join(root, '.codoptic', 'evals', 'agent-x'), { recursive: true });
  writeFileSync(path.join(root, '.codoptic', 'evals', 'agent-x', 'case-1.json'), '{}\n');
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'project'], root);
  // The person's unsaved work: one tracked edit and one new file.
  writeFileSync(path.join(root, 'notes.md'), 'committed line\nunsaved line\n');
  writeFileSync(path.join(root, 'new.md'), 'not added yet\n');
});

afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('B8: unsaved changes are named and can be included', () => {
  it('names the tracked and the new files, and not the saved examples', () => {
    const changes = unsavedChanges(root);
    expect(changes.tracked).toEqual(['notes.md']);
    expect(changes.untracked).toEqual(['new.md']);
  });

  it('without the tick, the copy is the last commit', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('committed line\n');
    });
  });

  it('with the tick, the copy has the tracked unsaved change and the new file stays out', async () => {
    await inThrowawayCopy(root, async (dir) => {
      expect(readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('committed line\nunsaved line\n');
      expect(() => readFileSync(path.join(dir, 'new.md'), 'utf8')).toThrow();
    }, { withUnsaved: true });
  });

  it('the project keeps its unsaved change', () => {
    expect(readFileSync(path.join(root, 'notes.md'), 'utf8')).toBe('committed line\nunsaved line\n');
  });
});
