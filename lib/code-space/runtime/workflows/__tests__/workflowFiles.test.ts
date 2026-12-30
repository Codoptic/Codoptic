// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWorkflow, type WorkflowHelperRunner } from '../workflowEngine';
import { InstructionLoader } from '../../instructionLoader';
import { instructionHash } from '../../workspaceTrust';
import { parseWorkflowCall } from '../workflowCall';
import { draftWorkflowText } from '../workflowDraft';
import { parseWorkflow } from '../workflowFormat';
import { resolveWorkflows, saveWorkflowFile, workflowListings, PROJECT_WORKFLOW_DIR, type WorkflowFile } from '../workflowFiles';

// Discovery uses the same folders and trust rule as commands: a project's workflows apply only in a trusted workspace.

const GOOD = `---
name: review-change
description: Review a change from several angles
inputs: target, focus?
---

## split
- check: list
List the files of {{input.target}}.

## review
- needs: split
- each: split
Review {{item}} for {{input.focus}} problems.
`;

let root: string;
let userRoot: string;
let runsDir: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-project-'));
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-user-'));
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-runs-'));
  await mkdir(path.join(root, PROJECT_WORKFLOW_DIR), { recursive: true });
});
afterEach(async () => {
  for (const dir of [root, userRoot, runsDir]) await rm(dir, { recursive: true, force: true });
});

// The built-in workflows are always listed too; these tests look at the person's and the project's own files.
const own = (items: WorkflowFile[]) => items.filter((item) => item.origin !== 'builtin');

const putProject = (name: string, text: string) => writeFile(path.join(root, PROJECT_WORKFLOW_DIR, `${name}.md`), text);
const putUser = (name: string, text: string) => writeFile(path.join(userRoot, `${name}.md`), text);

describe('finding workflows, with the trust rule', () => {
  it('lists a project workflow only in a trusted workspace, and a user workflow either way', async () => {
    await putProject('review-change', GOOD);
    await putUser('tidy', GOOD.replace('review-change', 'tidy'));

    const untrusted = await resolveWorkflows({ projectRoot: root, projectTrusted: false, userRoot });
    expect(own(untrusted.workflows).map((item) => item.name)).toEqual(['tidy']);

    const trusted = await resolveWorkflows({ projectRoot: root, projectTrusted: true, userRoot });
    expect(own(trusted.workflows).map((item) => `${item.origin}:${item.name}`).sort()).toEqual(['project:review-change', 'user:tidy']);
  });

  it('reports a bad project file with its line and reason, and leaves it out', async () => {
    await putProject('broken', GOOD.replace('name: review-change', 'name: broken').replace('{{input.focus}}', '{{input.nope}}'));
    const found = await resolveWorkflows({ projectRoot: root, projectTrusted: true, userRoot });
    expect(own(found.workflows)).toEqual([]);
    expect(found.findings).toEqual([expect.stringMatching(/broken\.md: line \d+: uses input "nope", which the workflow does not declare/)]);
  });

  it('refuses a file whose name in the front matter is not its file name', async () => {
    await putProject('other-name', GOOD);
    const found = await resolveWorkflows({ projectRoot: root, projectTrusted: true, userRoot });
    expect(own(found.workflows)).toEqual([]);
    expect(found.findings).toEqual([expect.stringContaining('the file is named "other-name"')]);
  });

  it('a project workflow shadows a user one of the same name, and says so', async () => {
    await putProject('review-change', GOOD);
    await putUser('review-change', GOOD);
    const found = await resolveWorkflows({ projectRoot: root, projectTrusted: true, userRoot });
    expect(own(found.workflows).map((item) => item.origin)).toEqual(['project']);
    expect(found.findings).toEqual([expect.stringContaining('user workflow is shadowed by the project workflow')]);
  });
});

async function listed(): Promise<WorkflowFile[]> {
  await putProject('review-change', GOOD);
  return (await resolveWorkflows({ projectRoot: root, projectTrusted: true, userRoot })).workflows;
}

describe('trust', () => {
  it('puts workflow files in the workspace trust unit, so changing one asks again', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), 'rules');
    await putProject('review-change', GOOD);
    const first = instructionHash(await new InstructionLoader().loadProjectInstructions(root));
    await putProject('review-change', GOOD.replace('Review {{item}}', 'Check {{item}}'));
    const loaded = await new InstructionLoader().loadProjectInstructions(root);
    expect(instructionHash(loaded)).not.toBe(first);
    expect(loaded.map((item) => item.path)).toContain(`${PROJECT_WORKFLOW_DIR}/review-change.md`);
  });
});

describe('the slash menu', () => {
  it('lists each workflow with its input hint, and /workflows itself, but not a name a command already uses', async () => {
    const workflows = await listed();
    const names = (taken: string[]) => workflowListings(workflows, new Set(taken)).map((item) => item.name);
    expect(names([])).toEqual(['review-change', 'change-many-files', 'research-question', 'workflows']);
    expect(workflowListings(own(workflows), new Set())[0]).toEqual({ name: 'review-change', description: 'Review a change from several angles', argumentHint: 'target focus', origin: 'workflow' });
    expect(names(['review-change'])).toEqual(['change-many-files', 'research-question', 'workflows']);
  });
});

describe('calling a workflow: /workflows and /<name> <words>', () => {
  it('/workflows shows the list; a name that is no workflow is left to the other commands', async () => {
    const workflows = await listed();
    expect(parseWorkflowCall('/workflows', workflows)).toEqual({ kind: 'list' });
    expect(parseWorkflowCall('/deploy now', workflows)).toBeNull();
  });

  it('gives the words to the first input, and takes name=value for the others', async () => {
    const workflows = await listed();
    const call = parseWorkflowCall('/review-change src/app.ts focus=security', workflows);
    expect(call).toMatchObject({ kind: 'run', inputs: { target: 'src/app.ts', focus: 'security' } });
    expect(parseWorkflowCall('/review-change the whole repo', workflows)).toMatchObject({ kind: 'run', inputs: { target: 'the whole repo' } });
  });

  it('refuses, with what to type, when a required input is missing', async () => {
    const workflows = await listed();
    expect(parseWorkflowCall('/review-change', workflows)).toMatchObject({
      kind: 'refused',
      name: 'review-change',
      reason: 'needs target=…. Type /review-change target=…',
      missing: ['target'],
    });
  });
});

describe('a finished run becomes a workflow file', () => {
  it('drafts the steps that finished, checks the draft, and writes it only on save, never over an existing file', async () => {
    const workflow = parseWorkflow(GOOD);
    if (!workflow.ok) throw new Error('fixture');
    const runner: WorkflowHelperRunner = {
      async spawn(request) {
        if (/split/.test(request.task.split('\n')[0]!)) return { role: 'explorer', summary: '["a.ts","b.ts"]', success: true, toolCalls: 1 };
        return { role: 'explorer', summary: 'looked', success: true, toolCalls: 1 };
      },
    };
    const outcome = await runWorkflow({ workflow: workflow.workflow, inputs: { target: 'src', focus: 'security' }, runner, runsDir, runId: 'wf-draft-me' });
    expect(outcome.status).toBe('done');

    const loaded = (await import('../workflowStore')).loadRun(runsDir, 'wf-draft-me')!;
    const draft = draftWorkflowText({ run: loaded.run, nodes: loaded.nodes, name: 'review-change', description: 'Review a change from several angles' });
    expect(draft.problems).toEqual([]);
    expect(draft.text).toContain('## review');
    expect(draft.text).toContain('- each: split');
    expect(parseWorkflow(draft.text).ok).toBe(true);

    expect(await saveWorkflowFile(root, 'review-change', draft.text)).toMatchObject({ ok: true });
    expect(await readFile(path.join(root, PROJECT_WORKFLOW_DIR, 'review-change.md'), 'utf8')).toBe(draft.text);
    expect(await saveWorkflowFile(root, 'review-change', draft.text)).toMatchObject({ ok: false, reason: expect.stringContaining('already exists') });
    expect(await saveWorkflowFile(root, 'other-name', draft.text)).toMatchObject({ ok: false, reason: expect.stringContaining('not "other-name"') });
    expect(await saveWorkflowFile(root, 'bad-one', 'not a workflow')).toMatchObject({ ok: false, reason: expect.stringContaining('line 1') });
  });
});
