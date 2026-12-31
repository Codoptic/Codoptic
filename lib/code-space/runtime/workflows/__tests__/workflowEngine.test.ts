// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SubagentResult, SubagentSpawnRequest } from '../../subagentRunner';
import { runWorkflow, runWorkflowToEnd, type WorkflowEvent, type WorkflowHelperRunner } from '../workflowEngine';
import { loadRun, saveNode } from '../workflowStore';
import type { LimitSignal } from '../workflowLimits';
import { parseWorkflow, type Workflow } from '../workflowFormat';

// A fake helper runner: each call is recorded, and a script decides what the helper says. No model, no network.

type Reply = Partial<SubagentResult> & { limit?: LimitSignal };
type Script = (step: string, request: SubagentSpawnRequest, attempt: number) => Reply | Promise<Reply>;

function fakeRunner(script: Script = () => ({})) {
  const calls: Array<{ step: string; request: SubagentSpawnRequest }> = [];
  const attempts = new Map<string, number>();
  let active = 0;
  let peak = 0;
  let writersActive = 0;
  let writersPeak = 0;
  const runner: WorkflowHelperRunner = {
    async spawn(request) {
      const step = /Workflow step "([a-z-]+)"/.exec(request.task)?.[1] ?? '?';
      calls.push({ step, request });
      const attempt = (attempts.get(step) ?? 0) + 1;
      attempts.set(step, attempt);
      active += 1;
      peak = Math.max(peak, active);
      const writer = !request.readOnly;
      if (writer) {
        writersActive += 1;
        writersPeak = Math.max(writersPeak, writersActive);
      }
      try {
        const extra = await script(step, request, attempt);
        return { role: request.role, summary: 'ok', success: true, toolCalls: 1, ...extra };
      } finally {
        active -= 1;
        if (writer) writersActive -= 1;
      }
    },
  };
  return {
    runner,
    calls,
    steps: () => calls.map((call) => call.step),
    callsFor: (step: string) => calls.filter((call) => call.step === step).length,
    get peak() {
      return peak;
    },
    get writersPeak() {
      return writersPeak;
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function workflowOf(text: string): Workflow {
  const parsed = parseWorkflow(text);
  if (!parsed.ok) throw new Error(`fixture does not parse: ${JSON.stringify(parsed.errors)}`);
  return parsed.workflow;
}

const HEAD = `---
name: chain
description: A test workflow
inputs: target
---
`;

let runsDir: string;
beforeEach(async () => {
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-workflow-runs-'));
});
afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true });
});

describe('order and parallel steps', () => {
  it('runs a step only after the steps it needs have finished', async () => {
    const wf = workflowOf(`${HEAD}
## first
Start {{input.target}}.

## second
- needs: first
Continue {{result.first}}.

## third
- needs: second
Finish {{result.second}}.
`);
    const fake = fakeRunner((step) => ({ summary: `${step} said hi` }));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'the repo' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('done');
    expect(fake.steps()).toEqual(['first', 'second', 'third']);
    expect(fake.calls[1]!.request.task).toContain('Continue first said hi.');
    expect(fake.calls[0]!.request.task).toContain('Start the repo.');
    expect(fake.calls[0]!.request.readOnly).toBe(true);
    expect(fake.calls[0]!.request.role).toBe('explorer');
  });

  it('runs steps that do not depend on each other at the same time', async () => {
    const wf = workflowOf(`${HEAD}
## alpha
Look at alpha.

## beta
Look at beta.

## join
- needs: alpha, beta
Join {{result.alpha}} and {{result.beta}}.
`);
    const fake = fakeRunner(async () => {
      await sleep(30);
      return {};
    });
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir, maxParallel: 4 });
    expect(outcome.status).toBe('done');
    expect(fake.peak).toBe(2);
    expect(fake.steps().at(-1)).toBe('join');
  });

  it('never runs two write steps that change the same file at the same time, but runs writers on other files together', async () => {
    const same = workflowOf(`${HEAD}
## edit-one
- mode: write
- files: src/shared.ts
Change one.

## edit-two
- mode: write
- files: src/shared.ts
Change two.
`);
    const sameFake = fakeRunner(async () => {
      await sleep(30);
      return {};
    });
    await runWorkflow({ workflow: same, inputs: { target: 'x' }, runner: sameFake.runner, runsDir, maxParallel: 4 });
    expect(sameFake.writersPeak).toBe(1);

    const apart = workflowOf(`${HEAD}
## edit-one
- mode: write
- files: src/a.ts
Change one.

## edit-two
- mode: write
- files: src/b.ts
Change two.
`);
    const apartFake = fakeRunner(async () => {
      await sleep(30);
      return {};
    });
    await runWorkflow({ workflow: apart, inputs: { target: 'x' }, runner: apartFake.runner, runsDir, maxParallel: 4 });
    expect(apartFake.writersPeak).toBe(2);
    expect(apartFake.calls[0]!.request.readOnly).toBe(false);
    expect(apartFake.calls[0]!.request.isolation).toBe('worktree');
    expect(apartFake.calls[0]!.request.ownedFiles).toEqual(['src/a.ts']);
    expect(apartFake.calls[0]!.request.role).toBe('implementer');
  });

  it('starts a writing step from the branch of the writing step it needs', async () => {
    const chain = workflowOf(`${HEAD}
## edit-one
- mode: write
- files: src/a.ts
Change one.

## edit-two
- mode: write
- files: src/a.ts
- needs: edit-one
Change two, on top of change one.

## look
- needs: edit-two
- check: review: a.ts is right
Read a.ts and say whether it is right.
`);
    const chainFake = fakeRunner(async (step) => {
      if (step === 'edit-one') return { success: true, summary: 'Changed a.ts.', branch: 'codoptic/helper-one' };
      if (step === '?') return { success: true, summary: 'PASS: a.ts is right.' };
      return { success: true, summary: 'Changed a.ts again.', branch: 'codoptic/helper-two' };
    });
    await runWorkflow({ workflow: chain, inputs: { target: 'x' }, runner: chainFake.runner, runsDir, maxParallel: 4 });
    const second = chainFake.calls.find((call) => call.step === 'edit-two')!;
    expect(second.request.baseBranch).toBe('codoptic/helper-one');
    expect(chainFake.calls.find((call) => call.step === 'edit-one')!.request.baseBranch).toBeUndefined();
    // A read-only step that needs a writer reads a copy with that writer's work, not the project folder before the merge.
    const look = chainFake.calls.find((call) => call.step === 'look')!;
    expect(look.request.isolation).toBe('worktree');
    expect(look.request.baseBranch).toBe('codoptic/helper-two');
    // The review of that step reads the same copy: the check must see the same work the step did.
    const verdict = chainFake.calls.find((call) => call.request.role === 'critic')!;
    expect(verdict.request.baseBranch).toBe('codoptic/helper-two');
  });
});

describe('per-item steps', () => {
  it('runs a step once for each item of a list an earlier step returned, and gives the join all the results', async () => {
    const wf = workflowOf(`${HEAD}
## split
- check: list
List the files of {{input.target}}.

## review
- needs: split
- each: split
Review {{item}} for bugs.

## combine
- needs: review
Combine {{result.review}}.
`);
    const fake = fakeRunner((step, request) => {
      if (step === 'split') return { summary: 'Here they are: ["one.ts", "two.ts", "three.ts"]' };
      const item = /Review (\S+) for bugs/.exec(request.task)?.[1];
      return { summary: `bug check of ${item} done` };
    });
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'src' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('done');
    expect(fake.callsFor('review')).toBe(3);
    const combine = fake.calls.find((call) => call.step === 'combine')!.request.task;
    expect(combine).toContain('bug check of one.ts done');
    expect(combine).toContain('bug check of two.ts done');
    expect(combine).toContain('bug check of three.ts done');
  });

  it('refuses a list step that does not return a JSON list, and stops what needs it', async () => {
    const wf = workflowOf(`${HEAD}
## split
- check: list
List things.

## review
- needs: split
- each: split
Review {{item}}.

## after
- needs: review
After.
`);
    const fake = fakeRunner(() => ({ summary: 'I could not find any list here.' }));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes.find((node) => node.node === 'split')).toMatchObject({ state: 'failed', detail: expect.stringContaining('JSON list') });
    expect(fake.callsFor('review')).toBe(0);
    expect(outcome.nodes.find((node) => node.node === 'after')!.state).toBe('skipped');
  });
});

describe('checks and failures', () => {
  it('fails a step its review check does not pass, without retrying it', async () => {
    const wf = workflowOf(`${HEAD}
## find
- check: review: every finding names a file and a line
List the findings.

## report
- needs: find
Write the report from {{result.find}}.
`);
    // The checker is a read-only critic helper; it answers FAIL on its first line. Its task names no workflow step.
    const checking = fakeRunner((_step, request) => (request.role === 'critic' ? { summary: 'FAIL\nNo line numbers are given.' } : { summary: 'a finding with no line' }));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: checking.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes.find((node) => node.node === 'find')).toMatchObject({ state: 'failed', detail: expect.stringContaining('No line numbers') });
    expect(outcome.nodes.find((node) => node.node === 'report')!.state).toBe('skipped');
    expect(checking.callsFor('find')).toBe(1);
    expect(checking.calls.filter((call) => call.request.role === 'critic')).toHaveLength(1);
  });

  it('accepts a result the review check passes', async () => {
    const wf = workflowOf(`${HEAD}
## find
- check: review: the result is one line
Say one line.
`);
    const fake = fakeRunner((_step, request) => (request.role === 'critic' ? { summary: 'PASS\nIt is one line.' } : { summary: 'one line' }));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('done');
  });

  it('a step that fails says so and stops only what depends on it; independent steps still run', async () => {
    const wf = workflowOf(`${HEAD}
## broken
Do the broken thing.

## after-broken
- needs: broken
Use {{result.broken}}.

## independent
Do the other thing.
`);
    const fake = fakeRunner((step) => (step === 'broken' ? { success: false, summary: 'Failed: the file is not valid UTF-8' } : {}));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes).toEqual([
      expect.objectContaining({ node: 'broken', state: 'failed', detail: 'Failed: the file is not valid UTF-8' }),
      expect.objectContaining({ node: 'after-broken', state: 'skipped' }),
      expect.objectContaining({ node: 'independent', state: 'done' }),
    ]);
    expect(fake.callsFor('broken')).toBe(1);
  });

  it('retries once when the cause is a dropped connection, and then the step succeeds', async () => {
    const wf = workflowOf(`${HEAD}
## flaky
Do it.
`);
    const events: WorkflowEvent[] = [];
    const fake = fakeRunner((_step, _request, attempt) => (attempt === 1 ? { success: false, summary: 'Failed: socket hang up' } : {}));
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir, onEvent: (event) => events.push(event) });
    expect(outcome.status).toBe('done');
    expect(fake.callsFor('flaky')).toBe(2);
    expect(events.map((event) => event.state)).toContain('retrying');
  });

  it('pauses the run, not fails it, when a model limit remains after the retry, so Resume can go on', async () => {
    const wf = workflowOf(`${HEAD}
## first
Do the first thing.

## second
- needs: first
Do the second thing.
`);
    const limited = fakeRunner(() => ({ success: false, summary: 'Failed: usage limit reached, try again later' }));
    const paused = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: limited.runner, runsDir, runId: 'wf-limit-one' });
    expect(paused.status).toBe('paused_limit');
    expect(limited.callsFor('first')).toBe(2);
    expect(paused.nodes.find((node) => node.node === 'second')!.state).toBe('pending');

    const later = fakeRunner();
    const resumed = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: later.runner, runsDir, resume: 'wf-limit-one' });
    expect(resumed.status).toBe('done');
    expect(later.steps()).toEqual(['first', 'second']);
  });
});

describe('stop, resume and changes', () => {
  it('stops at once when the person stops the run: the running helper is cancelled and nothing new starts', async () => {
    const wf = workflowOf(`${HEAD}
## long
Do the long job.

## next
- needs: long
Then this.
`);
    const controller = new AbortController();
    const fake = fakeRunner(
      (_step, request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => resolve({ success: false, summary: 'It was stopped before it finished.' }));
          setTimeout(() => controller.abort(), 10);
        }),
    );
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir, signal: controller.signal });
    expect(outcome.status).toBe('stopped');
    expect(outcome.nodes.map((node) => node.state)).toEqual(['stopped', 'stopped']);
    expect(fake.steps()).toEqual(['long']);
  });

  it('resumes from the first step that is not finished, reusing the finished results without running them again', async () => {
    const wf = workflowOf(`${HEAD}
## a
Step a.

## b
- needs: a
Step b.

## c
- needs: b
Step c.
`);
    const first = fakeRunner((step) => (step === 'b' ? { success: false, summary: 'Failed: the tool timed out badly' } : { summary: `${step} result` }));
    const failed = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: first.runner, runsDir, runId: 'wf-resume-me' });
    expect(failed.status).toBe('failed');
    expect(first.steps()).toEqual(['a', 'b']);

    const second = fakeRunner((step) => ({ summary: `${step} again` }));
    const resumed = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: second.runner, runsDir, resume: 'wf-resume-me' });
    expect(resumed.status).toBe('done');
    expect(second.steps()).toEqual(['b', 'c']);
    expect(resumed.reused).toBe(1);
    expect(second.calls[1]!.request.task).toContain('Step c.');
    expect(second.calls[0]!.request.task).toContain('Step b.');
  });

  it('when a step is changed, runs it and everything after it again, and reuses the steps before it', async () => {
    const original = `${HEAD}
## a
Step a.

## b
- needs: a
Step b, version one.

## c
- needs: b
Step c.
`;
    const runOne = fakeRunner((step) => ({ summary: `${step} v1` }));
    await runWorkflow({ workflow: workflowOf(original), inputs: { target: 'x' }, runner: runOne.runner, runsDir, runId: 'wf-changed' });

    const edited = original.replace('Step b, version one.', 'Step b, version two.');
    const runTwo = fakeRunner((step) => ({ summary: `${step} v2` }));
    const outcome = await runWorkflow({ workflow: workflowOf(edited), inputs: { target: 'x' }, runner: runTwo.runner, runsDir, resume: 'wf-changed' });
    expect(outcome.status).toBe('done');
    expect(runTwo.steps()).toEqual(['b', 'c']);
    expect(outcome.reused).toBe(1);
  });

  it('an unchanged finished run is reused in full, so resuming it runs no helper', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do one thing.
`);
    await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: fakeRunner().runner, runsDir, runId: 'wf-done-already' });
    const again = fakeRunner();
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: again.runner, runsDir, resume: 'wf-done-already' });
    expect(outcome.status).toBe('done');
    expect(again.calls).toHaveLength(0);
    expect(outcome.reused).toBe(1);
  });
});

describe('inputs', () => {
  it('refuses to start, and starts no helper, when a required input is missing', async () => {
    const wf = workflowOf(`${HEAD}
## look
Look at {{input.target}}.
`);
    const fake = fakeRunner();
    const outcome = await runWorkflow({ workflow: wf, inputs: {}, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('refused');
    expect(outcome.reason).toBe('input "target" is required');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('typed model limits', () => {
  it('waits for the reset the provider stated, shows the wait, and resumes by itself', async () => {
    const wf = workflowOf(`${HEAD}
## first
Do the first thing.

## second
- needs: first
Do the second thing.
`);
    let calls = 0;
    const waits: number[] = [];
    const fake = fakeRunner(() => {
      calls += 1;
      return calls <= 2 ? { success: false, summary: 'Failed: quota', limit: { kind: 'rate_limit', waitMs: 4_000 } } : {};
    });
    const outcome = await runWorkflowToEnd(
      { workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir },
      { sleep: async () => {}, onWait: (ms) => waits.push(ms) },
    );
    expect(outcome.status).toBe('done');
    expect(waits).toEqual([4_000]);
    expect(fake.steps()).toEqual(['first', 'first', 'first', 'second']);
  });

  it('reads the helper\'s typed failure: a rate limit waits for its stated reset', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do it.
`);
    let calls = 0;
    const fake = fakeRunner(() => {
      calls += 1;
      return calls <= 2 ? { success: false, summary: 'Failed: the request was refused', failure: { kind: 'rate_limit', retryAfterMs: 4_000, message: 'rate limited' } } : {};
    });
    const waits: number[] = [];
    const outcome = await runWorkflowToEnd({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir }, { sleep: async () => {}, onWait: (ms) => waits.push(ms) });
    expect(outcome.status).toBe('done');
    expect(waits).toEqual([4_000]);
  });

  it('a model no key can call waits five minutes and resumes by itself; steps already done are not run again', async () => {
    const wf = workflowOf(`${HEAD}
## first
Do the first part.

## second
- needs: first
Do the second part.
`);
    const fake = fakeRunner((step, _request, attempt) => {
      if (step !== 'second') return {};
      return attempt <= 2 ? { success: false, summary: 'Failed: no key can call it', failure: { kind: 'model_missing', message: '404' } } : {};
    });
    const waits: number[] = [];
    const told: Array<{ kind: string }> = [];
    const outcome = await runWorkflowToEnd({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir }, { sleep: async (ms) => { waits.push(ms); }, onWait: (_ms, info) => { if (info) told.push(info); } });
    expect(outcome.status).toBe('done');
    expect(waits).toEqual([300_000]);
    expect(told).toEqual([expect.objectContaining({ kind: 'model_missing' })]);
    expect(fake.callsFor('first')).toBe(1);
    expect(fake.callsFor('second')).toBe(3);
  });

  it('names the model in the first pause, when the helper reports which model could not be called', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do it.
`);
    const fake = fakeRunner((_step, _request, attempt) => (attempt <= 2 ? { success: false, summary: 'Failed: no key can call fr-code', failure: { kind: 'model_missing', message: '404', model: 'fr-code' } } : {}));
    const infos: Array<{ model?: string }> = [];
    await runWorkflowToEnd({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir }, { sleep: async () => {}, onWait: (_ms, info) => { if (info) infos.push(info); } });
    expect(infos[0]?.model).toBe('fr-code');
  });

  it('a model missing for six hours is told once, and the run then tries hourly', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do it.
`);
    const fake = fakeRunner((_step, _request, attempt) => (attempt <= 150 ? { success: false, summary: 'Failed: no key can call it', failure: { kind: 'model_missing', message: '404' } } : {}));
    const waits: number[] = [];
    let told = 0;
    const outcome = await runWorkflowToEnd(
      { workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir },
      { sleep: async (ms) => { waits.push(ms); }, onWait: () => undefined, onLongOutage: () => { told += 1; } },
    );
    expect(outcome.status).toBe('done');
    expect(told).toBe(1);
    expect(waits.slice(0, 72).every((ms) => ms === 300_000)).toBe(true);
    expect(waits.slice(72)).toEqual([3_600_000, 3_600_000, 3_600_000]);
  });

  it('does not match words when a typed failure exists: an outage that mentions a quota is retried once and fails, not paused', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do it.
`);
    const fake = fakeRunner(() => ({ success: false, summary: 'Failed: quota text in the message', failure: { kind: 'upstream', message: 'quota' } }));
    const outcome = await runWorkflowToEnd({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir }, { sleep: async () => {}, onWait: () => {} });
    expect(fake.callsFor('only')).toBe(2);
    expect(outcome.status).toBe('failed');
  });

  it('a limit with no stated reset stays paused for the person to resume, and nothing waits', async () => {
    const wf = workflowOf(`${HEAD}
## only
Do it.
`);
    const fake = fakeRunner(() => ({ success: false, summary: 'Failed: quota', limit: { kind: 'rate_limit' } }));
    const waits: number[] = [];
    const outcome = await runWorkflowToEnd({ workflow: wf, inputs: { target: 'x' }, runner: fake.runner, runsDir }, { sleep: async () => {}, onWait: (ms) => waits.push(ms) });
    expect(outcome.status).toBe('paused_limit');
    expect(outcome.resumeInMs).toBeUndefined();
    expect(waits).toEqual([]);
  });
});

describe('a writing step that went quiet after its edit', () => {
  const quiet = `${HEAD}
## edit
- mode: write
- files: src/a.ts
Change a.ts.
`;
  const stalled = (summary: string) => ({ success: false, stalled: true, branch: 'codoptic/helper-quiet', changedFiles: ['src/a.ts'], summary });

  it('fails with its branch kept when it has no check', async () => {
    const fake = fakeRunner(async () => stalled('Stopped early: it edited src/a.ts.'));
    const ran = await runWorkflow({ workflow: workflowOf(quiet), inputs: { target: 'x' }, runner: fake.runner, runsDir, maxParallel: 4 });
    expect(ran.nodes.find((node) => node.node === 'edit')!.state).toBe('failed');
    expect(ran.nodes.find((node) => node.node === 'edit')!.detail).toMatch(/Stopped early/);
  });

  it('is done, and says it ended early, when its review check passes on the kept branch', async () => {
    const reviewed = `${HEAD}
## edit
- mode: write
- files: src/a.ts
- check: review: a.ts is right
Change a.ts.
`;
    const fake = fakeRunner(async (step) => (step === '?' ? { success: true, summary: 'PASS: a.ts is right.' } : stalled('Stopped early: it edited src/a.ts.')));
    const ran = await runWorkflow({ workflow: workflowOf(reviewed), inputs: { target: 'x' }, runner: fake.runner, runsDir, maxParallel: 4 });
    const node = ran.nodes.find((n) => n.node === 'edit')!;
    expect(node.state).toBe('done');
    expect(node.detail).toMatch(/ended early, check passed/);
    const verdict = fake.calls.find((call) => call.request.role === 'critic')!;
    expect(verdict.request.baseBranch).toBe('codoptic/helper-quiet');
  });

  it('fails, with its branch named, when its review check fails', async () => {
    const reviewed = `${HEAD}
## edit
- mode: write
- files: src/a.ts
- check: review: a.ts is right
Change a.ts.
`;
    const fake = fakeRunner(async (step) => (step === '?' ? { success: true, summary: 'FAIL: a.ts is still wrong.' } : stalled('Stopped early: it edited src/a.ts.')));
    const ran = await runWorkflow({ workflow: workflowOf(reviewed), inputs: { target: 'x' }, runner: fake.runner, runsDir, maxParallel: 4 });
    const node = ran.nodes.find((n) => n.node === 'edit')!;
    expect(node.state).toBe('failed');
    expect(node.detail).toMatch(/check did not pass/);
  });
});

describe('a review reads only a clear PASS, and is asked for one word once when its reply is unclear', () => {
  const reviewed = `${HEAD}
## find
- check: review: every finding names a line
List the findings.
`;
  const critics = (replies: string[]) => {
    let seen = 0;
    return fakeRunner((_step, request) => {
      if (request.role !== 'critic') return { summary: 'one finding' };
      seen += 1;
      return { summary: replies[Math.min(seen, replies.length) - 1] };
    });
  };

  it('a reviewer who says PASS after a vague first reply passes once it is asked for one word', async () => {
    const fake = critics(['I think it is fine.', 'PASS\nEvery finding names a line.']);
    const outcome = await runWorkflow({ workflow: workflowOf(reviewed), inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('done');
    const reviews = fake.calls.filter((call) => call.request.role === 'critic');
    expect(reviews).toHaveLength(2);
    expect(reviews[1]!.request.task).toMatch(/PASS or FAIL/);
  });

  it('a reviewer still unclear after the one more ask fails the step, with no third ask', async () => {
    const fake = critics(['I think it is fine.', 'Looks good to me.']);
    const outcome = await runWorkflow({ workflow: workflowOf(reviewed), inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(outcome.nodes.find((node) => node.node === 'find')!.state).toBe('failed');
    expect(fake.calls.filter((call) => call.request.role === 'critic')).toHaveLength(2);
  });

  it('a reviewer who says the result does not pass fails at once, and is not asked again', async () => {
    const fake = critics(['The result does not pass review.']);
    const outcome = await runWorkflow({ workflow: workflowOf(reviewed), inputs: { target: 'x' }, runner: fake.runner, runsDir });
    expect(outcome.status).toBe('failed');
    expect(fake.calls.filter((call) => call.request.role === 'critic')).toHaveLength(1);
  });
});

describe('resuming with a changed project or model', () => {
  const wf = workflowOf(`${HEAD}
## a
Step a.

## b
- needs: a
Step b.
`);
  /** A run that finished step a and failed at b, on the given project commit and model. */
  const failedRun = async (runId: string, commit: string, model?: string) => {
    const first = fakeRunner((step) => (step === 'b' ? { success: false, summary: 'Failed: the tool timed out badly' } : { summary: 'a result' }));
    await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: first.runner, runsDir, runId, projectRoot: runsDir, commitOf: () => commit, ...(model ? { model } : {}) });
    return first;
  };
  const resumeWith = async (runId: string, commit: string, model?: string) => {
    const events: WorkflowEvent[] = [];
    const again = fakeRunner();
    const outcome = await runWorkflow({ workflow: wf, inputs: { target: 'x' }, runner: again.runner, runsDir, resume: runId, projectRoot: runsDir, commitOf: () => commit, onEvent: (event) => events.push(event), ...(model ? { model } : {}) });
    return { outcome, again, events };
  };

  it('when the project commit changed, the finished step runs again and the run says why', async () => {
    await failedRun('wf-env-commit', 'commit-one');
    const { outcome, again, events } = await resumeWith('wf-env-commit', 'commit-two');
    expect(again.steps()).toEqual(['a', 'b']);
    expect(outcome.reused).toBe(0);
    expect(events.find((event) => event.node === 'a' && event.state === 'running')!.detail).toMatch(/project changed/);
  });

  it('when the model changed, the finished step runs again and the run says why', async () => {
    await failedRun('wf-env-model', 'commit-one', 'model-one');
    const { again, events } = await resumeWith('wf-env-model', 'commit-one', 'model-two');
    expect(again.steps()).toEqual(['a', 'b']);
    expect(events.find((event) => event.node === 'a' && event.state === 'running')!.detail).toMatch(/model changed/);
  });

  it('when nothing changed, the finished step is reused and no helper runs for it', async () => {
    await failedRun('wf-env-same', 'commit-one', 'model-one');
    const { outcome, again } = await resumeWith('wf-env-same', 'commit-one', 'model-one');
    expect(again.steps()).toEqual(['b']);
    expect(outcome.reused).toBe(1);
  });

  it('a finished step whose work was already merged into the project is kept, even when the project changed', async () => {
    await failedRun('wf-env-merged', 'commit-one');
    const stored = loadRun(runsDir, 'wf-env-merged')!.nodes.get('a')!;
    saveNode(runsDir, 'wf-env-merged', { ...stored, mergeCommit: 'merge-sha' });
    const { outcome, again, events } = await resumeWith('wf-env-merged', 'commit-two');
    expect(again.steps()).toEqual(['b']);
    expect(outcome.reused).toBe(1);
    expect(events.find((event) => event.node === 'a' && event.state === 'reused')!.detail).toMatch(/already in the project/);
  });
});

describe('resume after this run\'s own merge', () => {
  // Merges happen only when a run ends done or failed, so a pause after a merge is simulated by saving the merge commit on the record.
  const chain = workflowOf(`${HEAD}
## a
Step a.

## b
- needs: a
Step b, a read.

## c
- needs: b
Step c.
`);
  const failedAfterMerge = async (runId: string) => {
    const first = fakeRunner((step) => (step === 'c' ? { success: false, summary: 'Failed: the tool timed out badly' } : { summary: `${step} result` }));
    await runWorkflow({ workflow: chain, inputs: { target: 'x' }, runner: first.runner, runsDir, runId, projectRoot: runsDir, commitOf: () => 'commit-before' });
    const stored = loadRun(runsDir, runId)!.nodes.get('a')!;
    saveNode(runsDir, runId, { ...stored, mergeCommit: 'merge-of-a' });
  };
  const resumeAt = async (runId: string, commit: string) => {
    const events: WorkflowEvent[] = [];
    const again = fakeRunner();
    const outcome = await runWorkflow({ workflow: chain, inputs: { target: 'x' }, runner: again.runner, runsDir, resume: runId, projectRoot: runsDir, commitOf: () => commit, onEvent: (event) => events.push(event) });
    return { outcome, again, events };
  };

  it('a finished step that may act is not repeated after the project changed, since it could have pushed or sent something', async () => {
    const acting = workflowOf(`${HEAD}
## a
- mode: write
- files: notes/
Publish the notes.

## b
- needs: a
Step b.
`);
    const first = fakeRunner((step) => (step === 'b' ? { success: false, summary: 'Failed: the tool timed out badly' } : { summary: `${step} result` }));
    await runWorkflow({ workflow: acting, inputs: { target: 'x' }, runner: first.runner, runsDir, runId: 'wf-acting', projectRoot: runsDir, commitOf: () => 'commit-one' });
    const stored = loadRun(runsDir, 'wf-acting')!.nodes.get('a')!;
    saveNode(runsDir, 'wf-acting', { ...stored, state: 'done' });
    const events: WorkflowEvent[] = [];
    const again = fakeRunner();
    await runWorkflow({ workflow: acting, inputs: { target: 'x' }, runner: again.runner, runsDir, resume: 'wf-acting', projectRoot: runsDir, commitOf: () => 'commit-two', onEvent: (event) => events.push(event) });
    expect(again.steps()).not.toContain('a');
    expect(events.find((event) => event.node === 'a' && event.state === 'reused')!.detail).toMatch(/may have pushed or sent/);
  });

  it('with the project still at this run\'s own merge commit, the finished steps do not run again', async () => {
    await failedAfterMerge('wf-own-merge-only');
    const { outcome, again } = await resumeAt('wf-own-merge-only', 'merge-of-a');
    expect(again.steps()).toEqual(['c']);
    expect(outcome.reused).toBe(2);
  });

  it('after a commit of the person\'s on top, the read-only step runs again and says why; the merged step is kept', async () => {
    await failedAfterMerge('wf-own-merge-person');
    const { again, events } = await resumeAt('wf-own-merge-person', 'person-commit');
    expect(again.steps()).toEqual(['b', 'c']);
    expect(events.find((event) => event.node === 'b' && event.state === 'running')!.detail).toMatch(/project changed/);
    expect(events.find((event) => event.node === 'a' && event.state === 'reused')!.detail).toMatch(/already in the project/);
  });
});
