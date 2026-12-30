// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SubagentResult, SubagentSpawnRequest } from '../../subagentRunner';
import type { MergeOutcome } from '../../branchMerge';
import { runWorkflow, type WorkflowEvent, type WorkflowHelperRunner, type WorkflowOptions } from '../workflowEngine';
import { parseWorkflow } from '../workflowFormat';
import type { CommandCheckInput, CommandCheckOutcome } from '../workflowCommandCheck';
import type { WorkflowCheckDeps } from '../workflowChecks';
import { loadRun } from '../workflowStore';

// A fake helper and fake checks: no model, no git, no program is run. Each helper that edits reports a branch named after its attempt.

type Reply = Partial<SubagentResult>;

function helpers(script: (step: string, request: SubagentSpawnRequest, attempt: number) => Reply = () => ({ branch: 'codoptic/helper-1', changedFiles: ['src/a.ts'] })) {
  const calls: Array<{ step: string; request: SubagentSpawnRequest }> = [];
  const attempts = new Map<string, number>();
  const runner: WorkflowHelperRunner = {
    async spawn(request) {
      const step = /Workflow step "([a-z-]+)"/.exec(request.task)?.[1] ?? '?';
      calls.push({ step, request });
      const attempt = (attempts.get(step) ?? 0) + 1;
      attempts.set(step, attempt);
      return { role: request.role, summary: `${step} done`, success: true, toolCalls: 1, ...script(step, request, attempt) };
    },
  };
  return { runner, calls, forStep: (step: string) => calls.filter((call) => call.step === step) };
}

/** Check results in the order they are asked for. The last one repeats. */
function checksReturning(...outcomes: CommandCheckOutcome[]) {
  const seen: CommandCheckInput[] = [];
  const copies: Array<{ ref: string | undefined; label: string }> = [];
  const deps: WorkflowCheckDeps = {
    copy: (_root, ref, label) => {
      copies.push({ ref, label });
      return { ok: true, dir: `/copies/${ref ?? 'head'}`, release: () => {} };
    },
    combine: (_root, _runId, sources) => ({ ok: true, ref: sources.map((source) => source.branch).join('+') || undefined, release: () => {} }),
    run: async (input) => {
      seen.push(input);
      const next = outcomes.length > 1 ? outcomes.shift()! : outcomes[0]!;
      return next;
    },
  };
  return { deps, seen, copies };
}

const passed: CommandCheckOutcome = { status: 'passed', command: 'npm test' };
const failed = (lines: string[] = ['FAIL src/a.test.ts', 'expected 2 to be 3']): CommandCheckOutcome => ({ status: 'failed', command: 'npm test', lines });

function workflowOf(check: string) {
  const parsed = parseWorkflow(`---\nname: cmd\ndescription: Command checks\n---\n\n## build\n- mode: write\n- files: src/a.ts\n- check: command: ${check}\nAdd the feature.\n`);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.workflow;
}

const merged = (): MergeOutcome => ({ status: 'merged', files: [], swept: [] });

let runsDir: string;
beforeEach(async () => {
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-cmd-check-'));
});
afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true });
});

function options(over: Partial<WorkflowOptions> & { check: string }, runner: WorkflowHelperRunner, checks: WorkflowCheckDeps, events: WorkflowEvent[] = []): WorkflowOptions {
  const { check, ...rest } = over;
  return {
    workflow: workflowOf(check),
    inputs: {},
    runner,
    runsDir,
    projectRoot: '/project',
    checks,
    mergeDeps: { merge: () => merged(), checks: async () => ({ ok: true, output: '' }), head: () => 'abc', clean: () => true, reset: () => true },
    onEvent: (event) => events.push(event),
    ...rest,
  };
}

describe('a step with check: command:', () => {
  it('passes when the command passes in the step copy, and runs that copy on the step branch', async () => {
    const h = helpers();
    const c = checksReturning(passed);
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps));
    expect(outcome.status).toBe('done');
    expect(c.seen[0]).toMatchObject({ command: 'npm test', dir: '/copies/codoptic/helper-1', root: '/project' });
    expect(outcome.merge?.merged).toEqual(['build']);
    // A workflow step is one small task with its own check: it gets no loop journal.
    expect(h.forStep('build')[0]!.request.disallowedTools).toEqual(['loop_journal']);
  });

  it('repairs once after a failure, passing the last lines to the helper, then checks again', async () => {
    const h = helpers((_step, _request, attempt) => ({ branch: `codoptic/helper-${attempt}`, changedFiles: ['src/a.ts'] }));
    const c = checksReturning(failed(), passed);
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('done');
    const builds = h.forStep('build');
    expect(builds).toHaveLength(2);
    expect(builds[1]!.request.task).toContain('expected 2 to be 3');
    expect(builds[1]!.request.baseBranch).toBe('codoptic/helper-1');
    expect(events.some((event) => event.state === 'retrying' && event.lines?.includes('expected 2 to be 3'))).toBe(true);
  });

  it('gives a helper that gave up after a failing check one repair try, with the check\'s last lines', async () => {
    // The helper reports that it is blocked, with its edits kept on a branch. Its command check still decides whether to try again.
    const h = helpers((_step, _request, attempt) => (attempt === 1 ? { success: false, summary: 'Blocked: npm test still fails.', branch: 'codoptic/helper-1', changedFiles: ['src/a.ts'] } : { branch: `codoptic/helper-${attempt}`, changedFiles: ['src/a.ts'] }));
    const c = checksReturning(failed(), passed);
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('done');
    const builds = h.forStep('build');
    expect(builds).toHaveLength(2);
    expect(builds[1]!.request.task).toContain('expected 2 to be 3');
    expect(builds[1]!.request.baseBranch).toBe('codoptic/helper-1');
    expect(events.some((event) => event.state === 'retrying' && event.lines?.includes('expected 2 to be 3'))).toBe(true);
  });

  it('does not repair a helper that gave up when its check passes: its own report stands', async () => {
    const h = helpers((_step, _request, attempt) => (attempt === 1 ? { success: false, summary: 'Blocked by a missing key.', branch: 'codoptic/helper-1', changedFiles: ['src/a.ts'] } : {}));
    const c = checksReturning(passed);
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps));
    expect(outcome.status).toBe('failed');
    expect(h.forStep('build')).toHaveLength(1);
    expect(outcome.nodes.find((node) => node.node === 'build')!.detail).toMatch(/Blocked by a missing key/);
  });

  it('fails after a second failure, with the command and its last lines in the event', async () => {
    const h = helpers((_step, _request, attempt) => ({ branch: `codoptic/helper-${attempt}`, changedFiles: ['src/a.ts'] }));
    const c = checksReturning(failed(['FAIL src/a.test.ts']));
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('failed');
    expect(h.forStep('build')).toHaveLength(2);
    const last = events.filter((event) => event.node === 'build').at(-1)!;
    expect(last).toMatchObject({ state: 'failed', command: 'npm test', lines: ['FAIL src/a.test.ts'] });
    expect(outcome.merge).toBeUndefined();
  });

  it('does not pass a command that found no tests, and says so', async () => {
    const h = helpers();
    const c = checksReturning({ status: 'failed', command: 'npm test', lines: ['No test files found'], reason: 'no tests found' });
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('failed');
    expect(events.filter((event) => event.node === 'build').at(-1)?.detail).toContain('no tests found');
  });

  it('waits for approval of a risky command, names it, and goes on once it is approved', async () => {
    const h = helpers();
    const waiting: CommandCheckOutcome = { status: 'needs_approval', command: 'npm install', key: 'npm install' };
    const c = checksReturning(waiting, passed);
    const first = await runWorkflow(options({ check: 'npm install' }, h.runner, c.deps));
    expect(first.status).toBe('stopped');
    expect(first.approvals).toEqual([{ node: 'build', command: 'npm install', key: 'npm install' }]);
    expect(h.forStep('build')).toHaveLength(1);
    const second = await runWorkflow(options({ check: 'npm install', resume: first.runId, approved: ['npm install'] }, h.runner, c.deps));
    expect(second.status).toBe('done');
  });

  it('stops during the check when the person stops the run', async () => {
    const h = helpers();
    const controller = new AbortController();
    const c = checksReturning({ status: 'stopped', command: 'npm test' });
    const original = c.deps.run;
    c.deps.run = async (input) => {
      controller.abort();
      return original(input);
    };
    const outcome = await runWorkflow(options({ check: 'npm test', signal: controller.signal }, h.runner, c.deps));
    expect(outcome.status).toBe('stopped');
    expect(outcome.nodes.find((node) => node.node === 'build')?.state).toBe('stopped');
  });

  it('runs the workflow final check on the merged result, and leaves the project unchanged when it fails', async () => {
    const text = `---\nname: cmd\ndescription: Command checks\ncheck: command: npm test\n---\n\n## build\n- mode: write\n- files: src/a.ts\nAdd the feature.\n`;
    const parsed = parseWorkflow(text);
    if (!parsed.ok) throw new Error('fixture');
    const h = helpers();
    const c = checksReturning(failed(['FAIL whole suite']));  // the only check: the step has none of its own, so this is the final check
    let merges = 0;
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow({ ...options({ check: 'npm test' }, h.runner, c.deps, events), workflow: parsed.workflow, mergeDeps: { merge: () => { merges += 1; return merged(); }, checks: async () => ({ ok: true, output: '' }), head: () => 'abc', clean: () => true, reset: () => true } });
    expect(outcome.status).toBe('failed');
    expect(merges).toBe(0);
    expect(outcome.merge?.held[0]?.reason).toContain('final check');
    expect(events.some((event) => event.node === 'final-check' && event.state === 'failed')).toBe(true);
  });
});

describe('several check lines', () => {
  it('runs them in order in the step copy, and stops at the first that fails', async () => {
    const text = `---\nname: cmd\ndescription: Command checks\n---\n\n## build\n- mode: write\n- files: src/a.ts\n- check: command: npm run build\n- check: command: npm test\nAdd the feature.\n`;
    const parsed = parseWorkflow(text);
    if (!parsed.ok) throw new Error('fixture');
    const h = helpers();
    const c = checksReturning(passed, failed(['FAIL src/a.test.ts']));
    const outcome = await runWorkflow({ ...options({ check: 'npm test' }, h.runner, c.deps), workflow: parsed.workflow });
    // The repair try runs the whole list again, from its first command.
    expect(c.seen.map((input) => input.command)).toEqual(['npm run build', 'npm test', 'npm run build']);
    expect(outcome.status).toBe('failed');
  });
});

describe('a writing step that went quiet after its edit, with a command check', () => {
  // The reply the helper runner gives for a stall: success false, stalled, the kept branch and the files it edited.
  const stalled = (): Reply => ({ success: false, stalled: true, branch: 'codoptic/helper-quiet', changedFiles: ['src/a.ts'], summary: 'Stopped early: it edited src/a.ts. It went quiet after being asked to finish, so it was stopped.' });

  it('is done, and says it ended early, when its command check passes on the kept branch', async () => {
    const h = helpers(() => stalled());
    const c = checksReturning(passed);
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('done');
    expect(c.copies[0]).toEqual({ ref: 'codoptic/helper-quiet', label: 'build' });
    expect(outcome.nodes.find((node) => node.node === 'build')!.detail).toMatch(/ended early, check passed/);
    expect(events.filter((event) => event.node === 'build').at(-1)).toMatchObject({ state: 'done' });
    expect(h.forStep('build')).toHaveLength(1);
  });

  it('is failed, with its edits kept on the branch, when its command check fails: it is not finished and not repaired', async () => {
    const h = helpers(() => stalled());
    const c = checksReturning(failed(['FAIL src/a.test.ts']));
    const events: WorkflowEvent[] = [];
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, c.deps, events));
    expect(outcome.status).toBe('failed');
    const node = outcome.nodes.find((n) => n.node === 'build')!;
    expect(node.state).toBe('failed');
    expect(node.detail).toMatch(/Stopped early, and `npm test` fails/);
    expect(node.detail).toMatch(/kept on branch codoptic\/helper-quiet/);
    expect(h.forStep('build')).toHaveLength(1);
    expect(events.filter((event) => event.node === 'build').some((event) => event.state === 'done')).toBe(false);
    expect(events.filter((event) => event.node === 'build').at(-1)).toMatchObject({ state: 'failed', command: 'npm test', lines: ['FAIL src/a.test.ts'] });
    expect(outcome.merge).toBeUndefined();
  });
});

describe('a stalled or failed step run again', () => {
  it('starts again from its own branch, so its work is not thrown away', async () => {
    const h = helpers((_step, _request, attempt) => ({ branch: `codoptic/helper-${attempt}`, changedFiles: ['src/a.ts'] }));
    const first = await runWorkflow(options({ check: 'npm test' }, h.runner, checksReturning(failed(), failed()).deps));
    expect(first.status).toBe('failed');
    const failedBranch = h.forStep('build')[1]!.request.baseBranch;
    expect(failedBranch).toBe('codoptic/helper-1');
    const h2 = helpers();
    const second = await runWorkflow(options({ check: 'npm test', resume: first.runId }, h2.runner, checksReturning(passed).deps));
    expect(second.status).toBe('done');
    expect(h2.forStep('build')[0]!.request.baseBranch).toBe('codoptic/helper-2');
  });

  // 31 Dec 2026: a resumed step wrote the same file again, git had nothing new to save, and the run said done without the file.
  it('keeps its own branch when the run again changes nothing more, so the finished work reaches the project', async () => {
    const h = helpers((_step, _request, attempt) => ({ branch: `codoptic/helper-${attempt}`, changedFiles: ['src/a.ts'] }));
    const first = await runWorkflow(options({ check: 'npm test' }, h.runner, checksReturning(failed(), failed()).deps));
    const h2 = helpers(() => ({ branch: undefined, changedFiles: undefined }));
    const c = checksReturning(passed);
    const second = await runWorkflow(options({ check: 'npm test', resume: first.runId }, h2.runner, c.deps));
    expect(second.status).toBe('done');
    expect(c.copies[0]!.ref).toBe('codoptic/helper-2');
    const kept = loadRun(runsDir, first.runId)!.nodes.get('build')!;
    expect(kept).toMatchObject({ state: 'done', branch: 'codoptic/helper-2', changedFiles: ['src/a.ts'] });
  });

  it('keeps the first try\'s branch when the repair try changes nothing more', async () => {
    const h = helpers((_step, _request, attempt) => (attempt === 1 ? { branch: 'codoptic/helper-1', changedFiles: ['src/a.ts'] } : { branch: undefined, changedFiles: undefined }));
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, checksReturning(failed(), passed).deps));
    expect(outcome.status).toBe('done');
    expect(loadRun(runsDir, outcome.runId)!.nodes.get('build')).toMatchObject({ branch: 'codoptic/helper-1', changedFiles: ['src/a.ts'] });
  });

  it('names the files of both tries when the repair changed another one', async () => {
    const h = helpers((_step, _request, attempt) => ({ branch: `codoptic/helper-${attempt}`, changedFiles: [attempt === 1 ? 'src/a.ts' : 'src/b.ts'] }));
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, checksReturning(failed(), passed).deps));
    expect(loadRun(runsDir, outcome.runId)!.nodes.get('build')).toMatchObject({ branch: 'codoptic/helper-2', changedFiles: ['src/a.ts', 'src/b.ts'] });
  });

  it('is failed, not done, when its files could not be saved', async () => {
    const h = helpers(() => ({ branch: undefined, changedFiles: undefined, unsaved: 'git commit failed: disk full. The files are still in /copies/x.' }));
    const outcome = await runWorkflow(options({ check: 'npm test' }, h.runner, checksReturning(passed).deps));
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes.find((node) => node.node === 'build')!.detail).toMatch(/could not be saved.*disk full.*still in/s);
  });
});
