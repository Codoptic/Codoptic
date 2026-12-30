// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workflowRunsDir } from '@/lib/code-space/runtime/workflows/workflowChat';
import { saveRun, type RunRecord } from '@/lib/code-space/runtime/workflows/workflowStore';
import { workflowNeedsFor } from '../workflowItems';

// The waiting states of saved-workflow runs as Needs you lists them. They are read from the run records on disk, so they
// are still there after a restart (nothing here is held in memory).

let root: string;
let stateDir: string;
const base = (runId: string, status: RunRecord['status'], extra: Partial<RunRecord> = {}): RunRecord => ({
  runId, workflow: 'tidy', inputs: {}, status, startedAt: 1, updatedAt: 9, steps: [{ id: 'write-a', needs: [], mode: 'write', check: { kind: 'text' }, does: 'x', inputs: [] }], ...extra,
});

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-needs-wf-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-needs-wf-project-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

describe('workflow runs in Needs you', () => {
  it('lists a run waiting for an OK, with the command, and opens its conversation', () => {
    saveRun(workflowRunsDir(root), base('wf-approve-1', 'stopped', { sessionId: 'session-7', approvals: [{ node: 'write-a', command: 'npm test', key: 'npm test #1' }] }));
    const [item] = workflowNeedsFor(root);
    expect(item).toMatchObject({ group: 'waiting', kind: 'workflow_approval', what: 'Waiting for your OK to run npm test.', href: '/code?session=session-7', sessionId: 'session-7', runId: 'wf-approve-1' });
  });

  it('an item for a waiting OK names the step to approve, and a limit or a stop can be resumed by its run id', () => {
    saveRun(workflowRunsDir(root), base('wf-approve-2', 'stopped', { sessionId: 'session-9', approvals: [{ node: 'write-a', command: 'npm test', key: 'npm test #2' }] }));
    saveRun(workflowRunsDir(root), base('wf-limit-2', 'paused_limit', { sessionId: 'session-10' }));
    const items = workflowNeedsFor(root);
    expect(items.find((item) => item.runId === 'wf-approve-2')!.resume).toEqual({ approve: 'write-a' });
    expect(items.find((item) => item.runId === 'wf-limit-2')!.resume).toEqual({});
  });

  it('lists a run paused for a model limit, and a run the person stopped', () => {
    saveRun(workflowRunsDir(root), base('wf-limit-1', 'paused_limit', { sessionId: 'session-8' }));
    saveRun(workflowRunsDir(root), base('wf-stop-1', 'stopped'));
    const items = workflowNeedsFor(root);
    expect(items.map((item) => item.kind).sort()).toEqual(['workflow_limit', 'workflow_stopped']);
    // A run recorded before its conversation was kept opens the runs page.
    expect(items.find((item) => item.runId === 'wf-stop-1')!.href).toBe('/runs');
  });

  it('a finished or running run is not listed', () => {
    saveRun(workflowRunsDir(root), base('wf-done-1', 'done'));
    saveRun(workflowRunsDir(root), base('wf-live-1', 'running'));
    expect(workflowNeedsFor(root)).toEqual([]);
  });
});
