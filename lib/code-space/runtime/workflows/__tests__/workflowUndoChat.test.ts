// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeBranch } from '../../branchMerge';
import { planWorkflowFlow, workflowRunsDir } from '../workflowChat';
import { saveNode, saveRun } from '../workflowStore';

// The two chat commands, /undo-workflow and /redo-workflow, on a real repository and a real run store. Nothing reaches a model.

const RUN_ID = 'wf-chat-undo-1';
let repo: string;
let userRoot: string;
let stateDir: string;
const git = (args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const read = (file: string) => readFile(path.join(repo, file), 'utf8');

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-undo-chat-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-undo-chat-user-'));
  repo = await mkdtemp(path.join(os.tmpdir(), 'codoptic-undo-chat-repo-'));
  git(['init', '-q', '-b', 'main']);
  await writeFile(path.join(repo, 'shared.txt'), 'one\ntwo\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  git(['checkout', '-q', '-b', 'wf-a']);
  await writeFile(path.join(repo, 'shared.txt'), 'one\nTWO\n');
  git(['commit', '-q', '-am', 'work']);
  git(['checkout', '-q', 'main']);
  // The run merged wf-a, and its node kept the merge commit.
  const merged = mergeBranch(repo, 'wf-a');
  if (merged.status !== 'merged') throw new Error(`setup merge: ${merged.status}`);
  const runs = workflowRunsDir(repo);
  saveRun(runs, { runId: RUN_ID, workflow: 'tidy', inputs: {}, status: 'done', startedAt: 1_000, updatedAt: 1_001, steps: [{ id: 'write-a', needs: [], mode: 'write', check: { kind: 'text' }, does: 'x', inputs: [] }] });
  saveNode(runs, RUN_ID, { node: 'write-a', step: 'write-a', key: 'k', state: 'done', result: '', branch: 'wf-a', changedFiles: ['shared.txt'], mergeCommit: git(['rev-parse', 'HEAD']), finishedAt: 1_002 });
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const plan = (typed: string) => planWorkflowFlow({ typed, previousAssistant: '', projectRoot: repo, projectTrusted: false, userRoot });

describe('/undo-workflow and /redo-workflow in chat', () => {
  it('/undo-workflow takes the run back and says so, with the redo command', async () => {
    const result = await plan(`/undo-workflow ${RUN_ID}`);

    expect(result).toEqual({ kind: 'answer', text: expect.stringContaining('Undone /tidy') });
    expect((result as { text: string }).text).toContain(`/redo-workflow ${RUN_ID}`);
    expect(await read('shared.txt')).toBe('one\ntwo\n');
  });

  it('a second /undo-workflow says it is already undone and changes nothing', async () => {
    await plan(`/undo-workflow ${RUN_ID}`);
    const head = git(['rev-parse', 'HEAD']);

    const again = await plan(`/undo-workflow ${RUN_ID}`);

    expect((again as { text: string }).text).toContain('already undone');
    expect(git(['rev-parse', 'HEAD'])).toBe(head);
  });

  it('/redo-workflow puts the run back after an undo, and refuses when nothing is undone', async () => {
    const early = await plan(`/redo-workflow ${RUN_ID}`);
    expect((early as { text: string }).text).toContain('not undone');

    await plan(`/undo-workflow ${RUN_ID}`);
    const redo = await plan(`/redo-workflow ${RUN_ID}`);

    expect((redo as { text: string }).text).toContain('Put back /tidy');
    expect(await read('shared.txt')).toBe('one\nTWO\n');
  });

  it('refuses a run id that is not one', async () => {
    const bad = await plan('/undo-workflow ../../etc');
    expect((bad as { text: string }).text).toContain('is not a workflow run id');
  });
});
