// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planWorkflowFlow, workflowRunsDir } from '../workflowChat';
import { runWorkflow } from '../workflowEngine';
import { parseWorkflow } from '../workflowFormat';
import { BUILTIN_WORKFLOWS } from '../builtinWorkflows';
import { loadRun, newRunId } from '../workflowStore';

let root: string;
let userRoot: string;
let stateDir: string;
let savedState: string | undefined;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-chat-root-'));
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-chat-user-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-chat-state-'));
  // Workflow runs are kept in the project's state folder: point it at a temporary folder, never the real one.
  savedState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await mkdir(path.join(root, '.codoptic', 'workflows'), { recursive: true });
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  await rm(root, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const plan = (typed: string, previousAssistant = '') => planWorkflowFlow({ typed, previousAssistant, projectRoot: root, projectTrusted: false, userRoot });

describe('a workflow that cannot be loaded', () => {
  it('says why, and does not run the built-in one of the same name in its place', async () => {
    await mkdir(path.join(root, '.codoptic', 'workflows'), { recursive: true });
    await writeFile(path.join(root, '.codoptic', 'workflows', 'research-question.md'), '---\nname: research-question\n---\n\n## gather\n- needs: nothing-here\nDo it.\n', 'utf8');
    const answer = await planWorkflowFlow({ typed: '/research-question where', previousAssistant: '', projectRoot: root, projectTrusted: true, userRoot });
    expect(answer).toMatchObject({ kind: 'answer', text: expect.stringContaining('/research-question could not be loaded') });
    expect(answer).toMatchObject({ text: expect.stringContaining('nothing-here') });
  });
});

describe('a workflow message', () => {
  it('lists the saved workflows for /workflows', async () => {
    const found = await plan('/workflows');
    expect(found).toMatchObject({ kind: 'answer', text: expect.stringContaining('/research-question') });
  });

  it('asks one short question for a missing input, and the next message fills it and starts the run', async () => {
    const asked = await plan('/research-question');
    expect(asked).toMatchObject({ kind: 'answer', text: expect.stringContaining('What question should /research-question use?') });
    if (asked?.kind !== 'answer') throw new Error('expected a question');
    const answered = await plan('where are tokens issued', asked.text);
    expect(answered).toMatchObject({ kind: 'run', call: { workflow: { name: 'research-question' }, inputs: { question: 'where are tokens issued' } } });
  });

  it('a message that is not a workflow is left alone', async () => {
    expect(await plan('just a normal question')).toBeNull();
    expect(await plan('/deploy now')).toBeNull();
  });

  it('starts the run for a complete call, and for resume and rerun from a run id', async () => {
    expect(await plan('/research-question where is the login')).toMatchObject({ kind: 'run', call: { inputs: { question: 'where is the login' } } });
    const id = 'wf-test-resume';
    expect(await plan(`/research-question run=${id}`)).toMatchObject({ kind: 'run', call: { resume: id } });
    expect(await plan(`/research-question run=${id} from=write-up`)).toMatchObject({ kind: 'run', call: { resume: id, rerunFrom: 'write-up' } });
    expect(await plan('/research-question run=../../etc')).toMatchObject({ kind: 'answer', text: expect.stringContaining('not a run id') });
  });
});

describe('rerunning from a step', () => {
  it('runs the step and everything after it again, and reuses what came before', async () => {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['research-question']!);
    if (!wf.ok) throw new Error('fixture');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-rerun-'));
    const calls: string[] = [];
    const runner = {
      async spawn(request: { task: string; role: string }) {
        calls.push(/Workflow step "([a-z-]+)"/.exec(request.task)?.[1] ?? 'checker');
        return { role: request.role, success: true, summary: request.role === 'critic' ? 'PASS' : 'ok', toolCalls: 1 };
      },
    };
    const runId = newRunId();
    try {
      await runWorkflow({ workflow: wf.workflow, inputs: { question: 'q' }, runner, runsDir: dir, runId });
      calls.length = 0;
      const again = await runWorkflow({ workflow: wf.workflow, inputs: { question: 'q' }, runner, runsDir: dir, resume: runId, rerunFrom: 'write-up' });
      expect(again.status).toBe('done');
      // The gather step is reused; write-up and the claim check run again, and the check's critic answers too.
      expect(calls).toEqual(['write-up', 'check-claims', 'checker']);
      expect(loadRun(dir, runId)).not.toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('saving a finished run as a workflow', () => {
  async function finishedRun(): Promise<string> {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['research-question']!);
    if (!wf.ok) throw new Error('fixture');
    const runner = {
      async spawn(request: { role: string }) {
        return { role: request.role, success: true, summary: request.role === 'critic' ? 'PASS' : 'ok', toolCalls: 1 };
      },
    };
    const runId = newRunId();
    await runWorkflow({ workflow: wf.workflow, inputs: { question: 'q' }, runner, runsDir: workflowRunsDir(root), runId });
    return runId;
  }

  it('shows the draft, saves it on yes into the project folder, and never overwrites an existing name', async () => {
    const runId = await finishedRun();
    const drafted = await plan(`/save-workflow ${runId}`);
    expect(drafted).toMatchObject({ kind: 'answer', text: expect.stringContaining('Draft of /research-question-copy') });
    if (drafted?.kind !== 'answer') throw new Error('expected a draft');
    const saved = await plan('yes', drafted.text);
    expect(saved).toMatchObject({ kind: 'answer', text: expect.stringContaining('Saved /research-question-copy') });
    const file = await readFile(path.join(root, '.codoptic', 'workflows', 'research-question-copy.md'), 'utf8');
    expect(parseWorkflow(file).ok).toBe(true);
    const again = await plan('yes', drafted.text);
    expect(again).toMatchObject({ kind: 'answer', text: expect.stringContaining('already exists') });
  });

  it('refuses an unknown run, and a run id that is not one', async () => {
    expect(await plan('/save-workflow wf-missing-run')).toMatchObject({ kind: 'answer', text: expect.stringContaining('no workflow run') });
    expect(await plan('/save-workflow ../etc')).toMatchObject({ kind: 'answer', text: expect.stringContaining('not a workflow run id') });
  });
});
