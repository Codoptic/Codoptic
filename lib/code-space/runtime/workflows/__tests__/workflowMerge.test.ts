// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeWorkBranches } from '../workflowMerge';

// Real git repositories in a temporary folder; the project's checks are stubbed so the test does not run a test suite.

const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

let repo: string;
beforeEach(async () => {
  repo = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-merge-'));
  git(repo, ['init', '-q', '-b', 'main']);
  await writeFile(path.join(repo, 'base.txt'), 'base\n');
  await writeFile(path.join(repo, 'shared.txt'), 'line\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'base']);
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

/** A branch from main with one new file, or with one change to shared.txt. */
function branch(name: string, file: string, text: string) {
  git(repo, ['checkout', '-q', '-b', name, 'main']);
  return writeFile(path.join(repo, file), text).then(() => {
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', name]);
    git(repo, ['checkout', '-q', 'main']);
  });
}

const passing = async () => ({ ok: true, output: 'checks passed' });

describe('merging the branches of a run', () => {
  it('merges each write step branch in order, and says which were merged', async () => {
    await branch('wf-a', 'a.txt', 'a\n');
    await branch('wf-b', 'b.txt', 'b\n');
    const result = await mergeWorkBranches(repo, [
      { node: 'edit-a', branch: 'wf-a', changedFiles: ['a.txt'] },
      { node: 'edit-b', branch: 'wf-b', changedFiles: ['b.txt'] },
    ], { checks: passing });
    const head = git(repo, ['rev-parse', 'HEAD']);
    const firstMerge = git(repo, ['rev-parse', 'HEAD^1']);
    expect(result).toEqual({
      merged: ['edit-a', 'edit-b'],
      held: [],
      files: ['a.txt', 'b.txt'],
      // Each merged branch keeps the merge commit it made, so undo can revert exactly that commit.
      commits: [
        { node: 'edit-a', branch: 'wf-a', sha: firstMerge },
        { node: 'edit-b', branch: 'wf-b', sha: head },
      ],
    });
    expect(git(repo, ['show', 'HEAD:a.txt'])).toBe('a');
    expect(git(repo, ['show', 'HEAD:b.txt'])).toBe('b');
  });

  it('holds a branch that conflicts, names it, and leaves the project as it was', async () => {
    await branch('wf-x', 'shared.txt', 'x\n');
    await branch('wf-y', 'shared.txt', 'y\n');
    const before = git(repo, ['rev-parse', 'HEAD']);
    const result = await mergeWorkBranches(repo, [
      { node: 'edit-x', branch: 'wf-x', changedFiles: ['shared.txt'] },
      { node: 'edit-y', branch: 'wf-y', changedFiles: ['shared.txt'] },
    ], { checks: passing });
    expect(result.merged).toEqual(['edit-x']);
    expect(result.held).toEqual([expect.objectContaining({ node: 'edit-y', branch: 'wf-y', reason: expect.stringContaining('shared.txt') })]);
    expect(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
    expect(git(repo, ['status', '--porcelain'])).toBe('');
    expect(git(repo, ['rev-parse', 'HEAD'])).not.toBe(before);
  });

  it('undoes a merge whose checks fail, holds that branch with the reason, and carries on with the rest', async () => {
    await branch('wf-bad', 'bad.txt', 'bad\n');
    await branch('wf-good', 'good.txt', 'good\n');
    const checks = async (_dir: string, changed: string[]) => (changed.includes('bad.txt') ? { ok: false, output: 'test failed: bad.txt' } : { ok: true, output: 'ok' });
    const result = await mergeWorkBranches(repo, [
      { node: 'bad', branch: 'wf-bad', changedFiles: ['bad.txt'] },
      { node: 'good', branch: 'wf-good', changedFiles: ['good.txt'] },
    ], { checks });
    expect(result.merged).toEqual(['good']);
    expect(result.held).toEqual([expect.objectContaining({ node: 'bad', reason: expect.stringContaining('test failed: bad.txt') })]);
    expect(git(repo, ['show', 'HEAD:good.txt'])).toBe('good');
    expect(() => git(repo, ['show', 'HEAD:bad.txt'])).toThrow();
    expect(result.files).toEqual(['good.txt']);
  });

  it('leaves the merge and the person\'s commit alone when they commit while the checks run', async () => {
    await branch('wf-bad', 'bad.txt', 'bad\n');
    const checks = async (dir: string) => {
      // The person commits in the project while the checks run: the tree is clean again, but HEAD has moved.
      await writeFile(path.join(dir, 'person.txt'), 'mine\n');
      git(dir, ['add', '.']);
      git(dir, ['commit', '-q', '-m', 'person work']);
      return { ok: false, output: 'test failed: bad.txt' };
    };
    const result = await mergeWorkBranches(repo, [{ node: 'bad', branch: 'wf-bad', changedFiles: ['bad.txt'] }], { checks });
    expect(result.merged).toEqual([]);
    expect(result.held).toEqual([expect.objectContaining({ node: 'bad', reason: expect.stringContaining('nothing was undone') })]);
    expect(git(repo, ['show', 'HEAD:person.txt'])).toBe('mine');
    expect(git(repo, ['log', '--format=%s', '-1', 'HEAD'])).toBe('person work');
    expect(git(repo, ['show', 'HEAD:bad.txt'])).toBe('bad');
  });

  it('holds the later branches, with the reason, after a failed merge was left in the project', async () => {
    await branch('wf-bad', 'bad.txt', 'bad\n');
    await branch('wf-next', 'next.txt', 'next\n');
    const checks = async (dir: string, changed: string[]) => {
      if (changed.includes('bad.txt')) {
        await writeFile(path.join(dir, 'person.txt'), 'mine\n');
        git(dir, ['add', '.']);
        git(dir, ['commit', '-q', '-m', 'person work']);
        return { ok: false, output: 'test failed: bad.txt' };
      }
      return { ok: true, output: 'ok' };
    };
    const result = await mergeWorkBranches(repo, [
      { node: 'bad', branch: 'wf-bad', changedFiles: ['bad.txt'] },
      { node: 'next', branch: 'wf-next', changedFiles: ['next.txt'] },
    ], { checks });
    expect(result.merged).toEqual([]);
    expect(result.held.map((h) => h.node)).toEqual(['bad', 'next']);
    expect(result.held[1]!.reason).toContain('an earlier merge was left in the project');
    expect(() => git(repo, ['show', 'HEAD:next.txt'])).toThrow();
  });

  it('merges nothing and holds every branch while the person has uncommitted changes', async () => {
    await branch('wf-c', 'c.txt', 'c\n');
    await writeFile(path.join(repo, 'mine.txt'), 'uncommitted\n');
    const result = await mergeWorkBranches(repo, [{ node: 'c', branch: 'wf-c', changedFiles: ['c.txt'] }], { checks: passing });
    expect(result.merged).toEqual([]);
    expect(result.held).toEqual([expect.objectContaining({ node: 'c', reason: expect.stringContaining('not committed') })]);
  });
});

describe('the end of a run', () => {
  it('merges the branches of its write steps in workflow order, and holds a branch that conflicts with its name', async () => {
    const { runWorkflow } = await import('../workflowEngine');
    const { parseWorkflow } = await import('../workflowFormat');
    await branch('wf-one', 'one.txt', 'one\n');
    await branch('wf-two', 'shared.txt', 'two\n');
    await branch('wf-three', 'shared.txt', 'three\n');
    const parsed = parseWorkflow(`---
name: edit-three
description: Three writers
inputs: scope
---

## one
- mode: write
Change one.

## two
- mode: write
Change two.

## three
- mode: write
Change three.
`);
    if (!parsed.ok) throw new Error('fixture');
    const branches: Record<string, string> = { one: 'wf-one', two: 'wf-two', three: 'wf-three' };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-end-'));
    try {
      const outcome = await runWorkflow({
        workflow: parsed.workflow,
        inputs: { scope: 'x' },
        runsDir: dir,
        projectRoot: repo,
        mergeDeps: { checks: async () => ({ ok: true, output: 'ok' }) },
        runner: {
          async spawn(request) {
            const step = /Workflow step "([a-z]+)"/.exec(request.task)?.[1] ?? '';
            return { role: request.role, success: true, summary: `${step} done`, toolCalls: 1, branch: branches[step], changedFiles: [step === 'one' ? 'one.txt' : 'shared.txt'] };
          },
        },
      });
      expect(outcome.merge?.merged).toEqual(['one', 'two']);
      expect(outcome.merge?.held).toEqual([expect.objectContaining({ node: 'three', branch: 'wf-three' })]);
      expect(outcome.status).toBe('failed');
      expect(git(repo, ['status', '--porcelain'])).toBe('');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
