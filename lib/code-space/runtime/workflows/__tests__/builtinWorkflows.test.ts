// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SubagentSpawnRequest } from '../../subagentRunner';
import { BUILTIN_WORKFLOWS } from '../builtinWorkflows';
import { runWorkflow, type WorkflowHelperRunner } from '../workflowEngine';
import { parseWorkflow } from '../workflowFormat';

// Each built-in workflow runs start to end with a fake model that behaves like a small one: prose around its JSON, an
// empty list, and a verdict with no PASS or FAIL word in it. No real model or network is used.

type Reply = { summary: string; success?: boolean; limit?: unknown };
type Model = (step: string, request: SubagentSpawnRequest, nth: number) => Reply;

function smallModel(script: Model) {
  const calls: Array<{ step: string; role: string; task: string }> = [];
  const counts = new Map<string, number>();
  const runner: WorkflowHelperRunner = {
    async spawn(request) {
      const step = /Workflow step "([a-z-]+)"/.exec(request.task)?.[1] ?? 'checker';
      const nth = (counts.get(step) ?? 0) + 1;
      counts.set(step, nth);
      calls.push({ step, role: request.role, task: request.task });
      const reply = script(step, request, nth);
      return { role: request.role, success: reply.success ?? true, summary: reply.summary, toolCalls: 1 } as Awaited<ReturnType<WorkflowHelperRunner['spawn']>>;
    },
  };
  return { runner, calls, count: (step: string) => calls.filter((call) => call.step === step).length };
}

let runsDir: string;
beforeEach(async () => {
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-builtin-runs-'));
});
afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true });
});

describe('built-in workflows', () => {
  it('ships three workflows, each valid and named after its key', () => {
    expect(Object.keys(BUILTIN_WORKFLOWS).sort()).toEqual(['change-many-files', 'research-question', 'review-change']);
    for (const [name, text] of Object.entries(BUILTIN_WORKFLOWS)) {
      const parsed = parseWorkflow(text);
      expect({ name, ok: parsed.ok }).toEqual({ name, ok: true });
      if (parsed.ok) expect(parsed.workflow.name).toBe(name);
    }
  });

  it('review-change runs end to end: prose around the angle list, and a verdict with words around PASS', async () => {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['review-change']!);
    if (!wf.ok) throw new Error('fixture');
    const model = smallModel((step, request) => {
      if (step === 'angles') return { summary: 'Sure, here are the angles: ["correctness", "security"] hope this helps' };
      if (step === 'review') return { summary: `Found nothing for ${request.task.match(/Review (\S+) for/)?.[1] ?? 'it'}. no findings` };
      if (request.role === 'critic') return { summary: 'Verdict: PASS\nEvery finding names a line.' };
      return { summary: 'Short report: no findings held.' };
    });
    const outcome = await runWorkflow({ workflow: wf.workflow, inputs: { change: 'the login change' }, runner: model.runner, runsDir });
    expect(outcome.status).toBe('done');
    expect(model.count('review')).toBe(2);
    expect(model.calls.find((call) => call.step === 'report')!.task).toContain('Short report: no findings held.');
  });

  it('change-many-files runs end to end with an empty list: nothing to edit, and the summary still runs', async () => {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['change-many-files']!);
    if (!wf.ok) throw new Error('fixture');
    const model = smallModel((step) => (step === 'find-files' ? { summary: 'No files need it: []' } : { summary: 'Nothing to change.' }));
    const outcome = await runWorkflow({ workflow: wf.workflow, inputs: { change: 'rename foo', scope: 'src' }, runner: model.runner, runsDir });
    expect(outcome.status).toBe('done');
    expect(model.count('edit-file')).toBe(0);
    expect(model.count('summary')).toBe(1);
  });

  it('change-many-files holds the file whose verdict is missing, and says so, while the others are done', async () => {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['change-many-files']!);
    if (!wf.ok) throw new Error('fixture');
    const model = smallModel((step, request) => {
      if (step === 'find-files') return { summary: 'Files: ["a.ts", "b.ts"]' };
      if (step === 'edit-file') return { summary: `Edited ${request.task.match(/in (\S+) only/)?.[1]}` };
      if (request.role === 'critic') return { summary: request.task.includes('b.ts') ? 'it looks fine to me' : 'PASS' };
      return { summary: 'Summary written.' };
    });
    const outcome = await runWorkflow({ workflow: wf.workflow, inputs: { change: 'rename foo', scope: 'src' }, runner: model.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes.find((node) => node.node === 'edit-file')).toMatchObject({ state: 'failed', detail: expect.stringContaining('did not pass') });
    expect(outcome.nodes.find((node) => node.node === 'summary')!.state).toBe('skipped');
  });

  it('research-question runs end to end, and a passing claim check is accepted with words around it', async () => {
    const wf = parseWorkflow(BUILTIN_WORKFLOWS['research-question']!);
    if (!wf.ok) throw new Error('fixture');
    const model = smallModel((step, request) => {
      if (step === 'gather') return { summary: 'src/auth.ts:12 issues the token' };
      if (step === 'write-up') return { summary: 'Tokens are issued in src/auth.ts.' };
      if (request.role === 'critic') return { summary: 'Result: PASS, backed by src/auth.ts:12.' };
      return { summary: 'Every claim checked against the notes.' };
    });
    const outcome = await runWorkflow({ workflow: wf.workflow, inputs: { question: 'where are tokens issued' }, runner: model.runner, runsDir });
    expect(outcome.status).toBe('done');
    expect(model.count('check-claims')).toBe(1);
  });
});
