// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workflowRunsDir } from '../workflowChat';
import { resumeWaitingRun, type ResumeStart } from '../workflowResume';
import { saveRun, type RunRecord } from '../workflowStore';

// Approving or resuming a waiting run from Needs you: the server finds the run, looks up the approved key on its record, and
// starts the same chat message that /name run=... approve=... would. Nothing else reaches the agent.

let project: string;
let stateDir: string;

const record = (runId: string, patch: Partial<RunRecord> = {}): RunRecord => ({
  runId,
  workflow: 'tidy',
  inputs: {},
  status: 'stopped',
  startedAt: 1,
  updatedAt: 2,
  steps: [{ id: 'write-a', needs: [], mode: 'write', check: { kind: 'text' }, does: 'Change the file.', inputs: [] }],
  sessionId: 'conversation-1',
  approvals: [{ node: 'write-a', command: 'npm test', key: 'npm test #abc123' }],
  ...patch,
});

function starter(result: Awaited<ReturnType<ResumeStart>> = { ok: true, runId: 'run-new' }) {
  const calls: Array<{ projectRoot: string; sessionId: string; prompt: string }> = [];
  const start: ResumeStart = async (input) => {
    calls.push(input);
    return result;
  };
  return { start, calls };
}

const deps = (start: ResumeStart) => ({ locate: async () => project, start });

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-resume-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  project = await mkdtemp(path.join(os.tmpdir(), 'codoptic-resume-project-'));
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

describe('resuming a waiting run from Needs you', () => {
  it('approve names the step, and the chat message carries no key', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-approve'));
    const { start, calls } = starter();
    const result = await resumeWaitingRun({ runId: 'wf-resume-approve', approve: 'write-a' }, deps(start));
    expect(result).toEqual({ ok: true, runId: 'run-new' });
    expect(calls).toEqual([{ projectRoot: project, sessionId: 'conversation-1', prompt: '/tidy run=wf-resume-approve approve=write-a' }]);
    expect(calls[0]!.prompt).not.toContain('abc123');
  });

  it('a run paused by a limit resumes with no approval', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-limit', { status: 'paused_limit', approvals: [] }));
    const { start, calls } = starter();
    expect(await resumeWaitingRun({ runId: 'wf-resume-limit' }, deps(start))).toEqual({ ok: true, runId: 'run-new' });
    expect(calls[0]!.prompt).toBe('/tidy run=wf-resume-limit');
  });

  it('pressed twice, it starts once and the second press says why not', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-twice'));
    const { start, calls } = starter();
    await resumeWaitingRun({ runId: 'wf-resume-twice', approve: 'write-a' }, deps(start));
    const second = await resumeWaitingRun({ runId: 'wf-resume-twice', approve: 'write-a' }, deps(start));
    expect(second).toMatchObject({ ok: false, status: 409 });
    expect(calls).toHaveLength(1);
  });

  it('a run that is not waiting is refused and nothing starts', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-running', { status: 'running', approvals: [] }));
    const { start, calls } = starter();
    expect(await resumeWaitingRun({ runId: 'wf-resume-running' }, deps(start))).toMatchObject({ ok: false, status: 409 });
    expect(calls).toHaveLength(0);
  });

  it('an unknown run, a bad id, and an approval the run does not wait for are refused', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-known'));
    const { start, calls } = starter();
    expect(await resumeWaitingRun({ runId: 'wf-resume-missing' }, { locate: async () => null, start })).toMatchObject({ ok: false, status: 404 });
    expect(await resumeWaitingRun({ runId: '../etc' }, deps(start))).toMatchObject({ ok: false, status: 400 });
    expect(await resumeWaitingRun({ runId: 'wf-resume-known', approve: 'other-step' }, deps(start))).toMatchObject({ ok: false, status: 409, message: expect.stringContaining('no command waiting') });
    expect(calls).toHaveLength(0);
  });

  it('with several commands waiting, the step must be named', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-several', { approvals: [{ node: 'write-a', command: 'npm test', key: 'k1' }, { node: 'write-b', command: 'npm run lint', key: 'k2' }] }));
    const { start, calls } = starter();
    expect(await resumeWaitingRun({ runId: 'wf-resume-several' }, deps(start))).toMatchObject({ ok: false, status: 400 });
    expect(await resumeWaitingRun({ runId: 'wf-resume-several', approve: 'write-b' }, deps(start))).toEqual({ ok: true, runId: 'run-new' });
    expect(calls[0]!.prompt).toBe('/tidy run=wf-resume-several approve=write-b');
  });

  it('a waiting command must be named: a press with no step is refused and nothing starts', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-unnamed'));
    const { start, calls } = starter();
    const result = await resumeWaitingRun({ runId: 'wf-resume-unnamed' }, deps(start));
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a run with no conversation on record is refused, and a busy conversation says so', async () => {
    saveRun(workflowRunsDir(project), record('wf-resume-orphan', { sessionId: undefined }));
    const { start, calls } = starter();
    expect(await resumeWaitingRun({ runId: 'wf-resume-orphan', approve: 'write-a' }, deps(start))).toMatchObject({ ok: false, status: 409 });
    saveRun(workflowRunsDir(project), record('wf-resume-busy'));
    const busy = starter({ ok: false, error: 'This project is busy with another run.', refusal: 'project_busy' });
    expect(await resumeWaitingRun({ runId: 'wf-resume-busy', approve: 'write-a' }, deps(busy.start))).toEqual({ ok: false, status: 409, message: 'This project is busy with another run.' });
    expect(calls).toHaveLength(0);
  });
});
