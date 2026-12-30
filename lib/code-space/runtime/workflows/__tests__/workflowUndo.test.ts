// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeBranch } from '../../branchMerge';
import { redoWorkflowRun, undoWorkflowRun, workflowUndoState } from '../workflowUndo';
import { saveNode, saveRun, type NodeRecord, type RunRecord } from '../workflowStore';

// Real git repositories in temporary folders. Each "workflow run" merges two write branches with the project's own merge,
// then undo and redo are run against the repository, with no mocks.

const RUN_ID = 'wf-test-abc123';
const NAME = 'tidy';
let repo: string;
let runsDir: string;
const started = 1_000;

const git = (args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const read = (file: string) => readFile(path.join(repo, file), 'utf8');
const write = (file: string, text: string) => writeFile(path.join(repo, file), text);

beforeEach(async () => {
  repo = await mkdtemp(path.join(os.tmpdir(), 'codoptic-undo-'));
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-undo-runs-'));
  git(['init', '-q', '-b', 'main']);
  await write('shared.txt', 'one\ntwo\nthree\n');
  await write('other.txt', 'a\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(runsDir, { recursive: true, force: true });
});

/** A branch from main that changes `file` to `text` (the whole file), committed on that branch only. */
function branchWith(name: string, file: string, text: string) {
  git(['checkout', '-q', '-b', name, 'main']);
  return write(file, text).then(() => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', `work on ${name}`]);
    git(['checkout', '-q', 'main']);
  });
}

/** Writes a finished run to the run store with its two write steps, so undo finds the branches from the run's own records. */
function recordRun(branches: Array<{ node: string; branch: string }>) {
  const run: RunRecord = {
    runId: RUN_ID,
    workflow: NAME,
    inputs: {},
    status: 'done',
    startedAt: started,
    updatedAt: started + 1,
    steps: branches.map((item) => ({ id: item.node, needs: [], mode: 'write', check: { kind: 'text' }, does: 'x', inputs: [] })),
  };
  saveRun(runsDir, run);
  for (const item of branches) {
    const record: NodeRecord = { node: item.node, step: item.node, key: 'k', state: 'done', result: '', branch: item.branch, changedFiles: [], finishedAt: started + 2 };
    saveNode(runsDir, RUN_ID, record);
  }
}

/** Writes a run with exact node records, for the tests that need recorded merge commits or changed files. */
function recordRunNodes(nodes: Array<{ node: string; branch: string; mergeCommit?: string; changedFiles?: string[] }>) {
  saveRun(runsDir, { runId: RUN_ID, workflow: NAME, inputs: {}, status: 'done', startedAt: started, updatedAt: started + 1, steps: nodes.map((item) => ({ id: item.node, needs: [], mode: 'write', check: { kind: 'text' }, does: 'x', inputs: [] })) });
  for (const item of nodes) {
    saveNode(runsDir, RUN_ID, { node: item.node, step: item.node, key: 'k', state: 'done', result: '', branch: item.branch, changedFiles: item.changedFiles ?? [], ...(item.mergeCommit ? { mergeCommit: item.mergeCommit } : {}), finishedAt: started + 2 });
  }
}

/** Merges each branch with the project's own merge, as a finished run does. Returns the merged head. */
function mergeAll(branches: string[]) {
  for (const branch of branches) {
    const outcome = mergeBranch(repo, branch);
    if (outcome.status !== 'merged') throw new Error(`setup merge failed for ${branch}: ${outcome.status}`);
  }
  return git(['rev-parse', 'HEAD']);
}

describe('undo of a finished workflow run', () => {
  it('takes back the run\'s merges cleanly, and the files return to their earlier text', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    await branchWith('wf-b', 'other.txt', 'a\nb\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }, { node: 'write-b', branch: 'wf-b' }]);
    mergeAll(['wf-a', 'wf-b']);
    expect(await read('other.txt')).toBe('a\nb\n');

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('undone');
    expect(await read('shared.txt')).toBe('one\ntwo\nthree\n');
    expect(await read('other.txt')).toBe('a\n');
    expect(git(['status', '--porcelain'])).toBe('');
    expect(workflowUndoState(repo, NAME, RUN_ID)).toBe('undone');
  });

  it('refuses when a later commit changed the same lines, and names the file', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    const before = mergeAll(['wf-a']);
    await write('shared.txt', 'one\nTWO and more\nthree\n');
    git(['commit', '-q', '-am', 'later edit to the same line']);
    const head = git(['rev-parse', 'HEAD']);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('refused');
    expect(result.files).toEqual(['shared.txt']);
    expect(git(['rev-parse', 'HEAD'])).toBe(head);
    expect(before).not.toBe(head);
    expect(await read('shared.txt')).toBe('one\nTWO and more\nthree\n');
  });

  it('keeps a later change to other files', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    mergeAll(['wf-a']);
    await write('other.txt', 'a\nlater\n');
    git(['commit', '-q', '-am', 'later edit elsewhere']);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('undone');
    expect(await read('shared.txt')).toBe('one\ntwo\nthree\n');
    expect(await read('other.txt')).toBe('a\nlater\n');
  });

  it('keeps the person\'s uncommitted changes, in the same file or another', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    mergeAll(['wf-a']);
    await write('other.txt', 'a\nmine, not committed\n');
    await write('shared.txt', 'one\nTWO\nthree\nmy own line\n');

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    // The run's line is taken back; the person's own unsaved line in the same file is kept as it is.
    expect(result.status).toBe('undone');
    expect(await read('shared.txt')).toBe('one\ntwo\nthree\nmy own line\n');
    expect(await read('other.txt')).toBe('a\nmine, not committed\n');
  });

  it('undoes the undo, which puts the run\'s work back, and can be undone again', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    mergeAll(['wf-a']);
    undoWorkflowRun(repo, runsDir, RUN_ID);

    const redo = redoWorkflowRun(repo, runsDir, RUN_ID);

    expect(redo.status).toBe('redone');
    expect(await read('shared.txt')).toBe('one\nTWO\nthree\n');
    expect(workflowUndoState(repo, NAME, RUN_ID)).toBe('active');
    expect(undoWorkflowRun(repo, runsDir, RUN_ID).status).toBe('undone');
  });

  it('a second undo while already undone changes nothing', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    mergeAll(['wf-a']);
    undoWorkflowRun(repo, runsDir, RUN_ID);
    const head = git(['rev-parse', 'HEAD']);

    const again = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(again.status).toBe('already');
    expect(git(['rev-parse', 'HEAD'])).toBe(head);
  });

  it('survives a restart in between: the state is read from the repository, not from memory', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);
    mergeAll(['wf-a']);
    undoWorkflowRun(repo, runsDir, RUN_ID);

    // A new process has no memory of the undo: only the repository and the run store are read.
    expect(workflowUndoState(repo, NAME, RUN_ID)).toBe('undone');
    expect(undoWorkflowRun(repo, runsDir, RUN_ID).status).toBe('already');
    expect(redoWorkflowRun(repo, runsDir, RUN_ID).status).toBe('redone');
  });

  it('says nothing was found when the run merged nothing', async () => {
    recordRun([{ node: 'write-a', branch: 'wf-a' }]);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('nothing');
    expect(git(['status', '--porcelain'])).toBe('');
  });

  it('reverts the merge commit the run recorded, not a later merge that only has the same subject', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    await branchWith('wf-x', 'other.txt', 'a\nperson\n');
    recordRunNodes([{ node: 'write-a', branch: 'wf-a', mergeCommit: mergeAll(['wf-a']), changedFiles: ['shared.txt'] }]);
    // A person's own merge, written with the same subject, changes other.txt.
    git(['merge', '--no-ff', '--no-edit', '-m', 'Merge wf-a', 'wf-x']);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('undone');
    expect(await read('shared.txt')).toBe('one\ntwo\nthree\n');
    expect(await read('other.txt')).toBe('a\nperson\n');
  });

  it('restores the run\'s files when nothing was committed and they still match the branch', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    await write('shared.txt', 'one\nTWO\nthree\n');
    recordRunNodes([{ node: 'write-a', branch: 'wf-a', changedFiles: ['shared.txt'] }]);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('undone');
    expect(await read('shared.txt')).toBe('one\ntwo\nthree\n');
  });

  it('refuses to restore a file the person changed after the run, and leaves it as it is', async () => {
    await branchWith('wf-a', 'shared.txt', 'one\nTWO\nthree\n');
    await write('shared.txt', 'one\nmine\nthree\n');
    recordRunNodes([{ node: 'write-a', branch: 'wf-a', changedFiles: ['shared.txt'] }]);

    const result = undoWorkflowRun(repo, runsDir, RUN_ID);

    expect(result.status).toBe('refused');
    expect(result.files).toEqual(['shared.txt']);
    expect(await read('shared.txt')).toBe('one\nmine\nthree\n');
  });
});
