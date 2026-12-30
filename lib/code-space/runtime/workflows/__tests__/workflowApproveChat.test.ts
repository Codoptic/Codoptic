// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planWorkflowFlow, workflowRunsDir } from '../workflowChat';
import { saveWorkflowFile } from '../workflowFiles';
import { saveRun, type RunRecord } from '../workflowStore';

// A run that stopped for the person's OK to run a command. `approve=1` on its resume uses the key kept on the run record;
// the key is never typed by the person.

const RUN_ID = 'wf-approve-chat-1';
let project: string;
let userRoot: string;
let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-approve-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  project = await mkdtemp(path.join(os.tmpdir(), 'codoptic-approve-project-'));
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-approve-user-'));
  const text = '---\nname: tidy\ndescription: Tidies a file.\n---\n\n## write-a\n- mode: write\n- check: text\nChange the file.\n';
  expect((await saveWorkflowFile(project, 'tidy', text)).ok).toBe(true);
  const record: RunRecord = {
    runId: RUN_ID, workflow: 'tidy', inputs: {}, status: 'stopped', startedAt: 1, updatedAt: 2,
    steps: [{ id: 'write-a', needs: [], mode: 'write', check: { kind: 'text' }, does: 'Change the file.', inputs: [] }],
    approvals: [{ node: 'write-a', command: 'npm test', key: 'npm test #abc123' }],
  };
  saveRun(workflowRunsDir(project), record);
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const plan = (typed: string) => planWorkflowFlow({ typed, previousAssistant: '', projectRoot: project, projectTrusted: true, userRoot });

describe('approving a waiting command from chat', () => {
  it('approve=1 resumes the run with the key kept on its record', async () => {
    const result = await plan(`/tidy run=${RUN_ID} approve=1`);
    expect(result).toMatchObject({ kind: 'run', call: { resume: RUN_ID, approved: ['npm test #abc123'] } });
  });

  it('a resume without approve=N approves nothing', async () => {
    const result = await plan(`/tidy run=${RUN_ID}`);
    expect(result).toMatchObject({ kind: 'run', call: { resume: RUN_ID } });
    expect(result && result.kind === 'run' ? result.call.approved : 'none').toBeUndefined();
  });

  it('approve=<step> names the step that waits, and an unknown step is refused', async () => {
    const byStep = await plan(`/tidy run=${RUN_ID} approve=write-a`);
    expect(byStep).toMatchObject({ kind: 'run', call: { approved: ['npm test #abc123'] } });
    const missing = await plan(`/tidy run=${RUN_ID} approve=2`);
    expect(missing).toEqual({ kind: 'answer', text: expect.stringContaining('no command waiting') });
  });
});
