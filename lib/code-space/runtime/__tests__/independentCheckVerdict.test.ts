import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { checkVerdict, type IndependentState } from '../independentTests/round';
import type { IndependentResult, Point } from '../independentTests/tester';
import { Supervisor } from '../supervisor';
import { verdictLead } from '../responsePolicy';
import { createGoal, loadGoal, updateGoal } from '../goalStore';
import type { AgentRuntimeRequest } from '../agentRuntime';

// Whether a check's result lets a goal or a run count as held. An unsettled check never does; a check with nothing to run says so.

const point = (id: string, requirement = `Requirement ${id}`): Point => ({ id, requirement, example: 'e', expected: 'x' });
const result = (partial: Partial<IndependentResult>): IndependentResult => ({ status: 'passed', points: [point('P1'), point('P2', 'Two sharps for D')], held: ['P1', 'P2'], faults: [], open: [], probes: {}, outputs: {}, ...partial });
const state = (partial: Partial<IndependentResult>): IndependentState => ({ mark: 'm', rounds: 1, result: result(partial) });

describe('what a check result lets a goal or a run say', () => {
  it('counts a check as held when most points held, and names the ones left open', () => {
    expect(checkVerdict(state({}), 2)).toEqual({ kind: 'held' });
    // Too little settled is not a pass.
    expect(checkVerdict(state({ status: 'unavailable', held: ['P1'], open: ['P2'] }), 2)).toEqual({ kind: 'unsettled', reason: 'not settled: Two sharps for D' });
    expect(checkVerdict(state({ status: 'passed', held: ['P1'], open: ['P2'] }), 2)).toEqual({ kind: 'held', open: ['Two sharps for D'] });
  });

  it('does not let a check that could not run pass', () => {
    expect(checkVerdict(state({ status: 'unavailable', held: [], open: ['P1', 'P2'], note: 'The probe would not run.' }), 2)).toEqual({ kind: 'unsettled', reason: 'not settled: Requirement P1; Two sharps for D' });
    expect(checkVerdict(state({ status: 'unavailable', points: [], held: [], open: [], note: 'The model did not list anything to check.' }), 2)).toEqual({ kind: 'unsettled', reason: 'The model did not list anything to check' });
  });

  it('does not let "nothing to check" pass when the request has agreed points', () => {
    expect(checkVerdict(state({ status: 'nothing_to_check', points: [], held: [], open: [] }), 2)).toMatchObject({ kind: 'unsettled' });
    expect(checkVerdict(state({ status: 'nothing_to_check', points: [], held: [], open: [], note: 'The request changes nothing that can be seen.' }), 0)).toEqual({ kind: 'not_checkable', reason: 'The request changes nothing that can be seen' });
  });

  it('does not let a change with no checkable code pass when points were agreed, and says so when none were', () => {
    expect(checkVerdict(null, 2)).toMatchObject({ kind: 'unsettled' });
    expect(checkVerdict(null, 0)).toEqual({ kind: 'not_checkable', reason: 'the change has no code that a check can call' });
    // Under suggest-only nothing was written, so the check is not run on purpose: that is not unsettled.
    expect(checkVerdict(null, 2, 'suggest_only')).toMatchObject({ kind: 'not_checkable' });
  });

  it('says plainly when the project has nothing that can run the check', () => {
    expect(checkVerdict(state({ status: 'no_runner', points: [], held: [], open: [], note: 'This kind of project has no test runner the independent check can use.' }), 2)).toEqual({ kind: 'not_checkable', reason: 'This kind of project has no test runner the independent check can use' });
  });

  it('is a fault only when a point is wrong', () => {
    expect(checkVerdict(state({ status: 'failed', faults: [{ point: point('P1'), probe: 'p', shown: 's', evidence: 'e', why: 'w' }] }), 2)).toEqual({ kind: 'faults' });
  });
});

describe('a run whose independent check did not settle', () => {
  it('is not verified, and the reason is a blocker', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 1,
      coherence: [],
      unresolvedEditFailures: '',
      validationRuns: [{ command: 'npm test', kind: 'test', status: 'passed', output: '' } as never],
      independentUnsettled: 'not settled: Two sharps for D',
    });
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toContain('could not settle');
    expect(new Supervisor().reconcile({ ledgerSize: 1, coherence: [], unresolvedEditFailures: '', validationRuns: [{ command: 'npm test', kind: 'test', status: 'passed', output: '' } as never] }).status).toBe('verified');
  });
});

describe('what the person reads when the check settled too little', () => {
  const line = (independentUnsettled: string) => new Supervisor().reconcile({ ledgerSize: 1, coherence: [], unresolvedEditFailures: '', validationRuns: [{ command: 'npm test', kind: 'test', status: 'passed', output: '' } as never], independentUnsettled }).blockers.join(' ');

  it('names two points and how many more, each whole or cut between words', () => {
    expect(line('not settled: move leaves an item unchanged.; the total is printed')).toBe('The independent check could not settle this by calling the code: move leaves an item unchanged; the total is printed.');
    const long = 'createItem must return an item exposing its name and quantity through functions that later modules call';
    expect(line(`not settled: ${long}; b; c; d`)).toBe('The independent check could not settle this by calling the code: createItem must return an item exposing its name and quantity through functions that…; b; and 2 more.');
    expect(line('the check could not run')).toBe('The independent check could not settle whether this does what you asked: the check could not run.');
  });
});

describe('the first line of a closing message that is not verified', () => {
  it('names the failed check by command, before anything the agent wrote', () => {
    expect(verdictLead({ blockers: ['Validation failed: pnpm run build.'] }, [{ command: 'pnpm run build', status: 'failed', output: '' }])).toBe('Not verified: `pnpm run build` failed.');
  });

  it('otherwise names the first open gate', () => {
    expect(verdictLead({ blockers: ['A gate is open.'] }, [])).toBe('Not verified: A gate is open.');
  });
});

// The goal driver, with a fake check: a goal is met only when the check held, or when nothing here can run it.
let dir: string;
let root: string;
const saved = { state: process.env.CODOPTIC_STATE_DIR, threads: process.env.CODE_SPACE_SESSION_THREAD_DIR };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-check-verdict-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
});

afterEach(async () => {
  for (const [name, value] of [['CODOPTIC_STATE_DIR', saved.state], ['CODE_SPACE_SESSION_THREAD_DIR', saved.threads]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const request = (content: string): AgentRuntimeRequest => ({
  sessionId: 's-verdict', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content }], mode: 'code', model: 'test', providerId: 'openai',
  apiKey: 'sk-test-secret-value', openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
} as AgentRuntimeRequest);

async function drive(check: (call: number) => IndependentState | null, agreed: Point[] | undefined, judge: (call: number) => { met: boolean; reason: string } = () => ({ met: true, reason: 'tests pass' })) {
  const { driveToGoal } = await import('../run/goalDriver');
  const created = await createGoal({ condition: 'every demand holds', maxMs: 60_000, root, request: request('x') });
  await updateGoal(created.sessionId, (record) => {
    record.runId = 'r';
  });
  const goal = { ...created, runId: 'r' };
  const ok = { completed: true, success: true, summary: 'All tests pass.', stopReason: 'completed' as const };
  const ctx = { runId: 'r', ledger: new Map([['src/a.ts', { afterContent: 'x' }]]), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined), agreedPoints: agreed };
  let calls = 0;
  let judged = 0;
  const sent: string[] = [];
  await driveToGoal({
    goal,
    loop: { run: async () => ok, continueWith: vi.fn(async (words: string) => { sent.push(words); return ok; }), exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never,
    ctx: ctx as never,
    options: {} as never,
    session: {} as never,
    prompt: 'x',
    newBudget: () => ({}) as never,
    judge: async () => judge((judged += 1)),
    independent: (async () => {
      calls += 1;
      return check(calls);
    }) as never,
    waitUnitMs: 1,
  });
  return { goal: await loadGoal('s-verdict'), calls, sent };
}

describe('a goal and its independent check', () => {
  it('is not met when the check cannot run: it is tried again, then the goal waits for a person to look', async () => {
    const { goal, calls } = await drive(() => state({ status: 'unavailable', points: [point('P1')], held: [], open: ['P1'], note: 'The probe would not run.' }), [point('P1')]);
    expect(calls).toBe(2);
    expect(goal).toMatchObject({ status: 'waiting' });
    expect(goal?.note).toMatch(/^Needs a look: The independent check could not settle, twice/);
  });

  it('is not met when the check finds nothing to call although the request has agreed points', async () => {
    const { goal } = await drive(() => null, [point('P1')]);
    expect(goal).toMatchObject({ status: 'waiting' });
    expect(goal?.note).toContain('Needs a look');
  });

  it('rests and asks again when the check is refused with 429, and is met once it settles', async () => {
    const refused = () => state({ status: 'unavailable', points: [], held: [], open: [], note: '429 Too Many Requests' });
    const { goal, calls } = await drive((call) => (call < 4 ? refused() : state({ points: [point('P1')], held: ['P1'], open: [] })), [point('P1')]);
    expect(calls).toBe(4);
    expect(goal).toMatchObject({ status: 'met' });
  });

  // The person's choice, 29 Dec 2026: a full provider never ends the wait. goal-long3 had stopped for a person after two refusals.
  it('keeps asking while the provider is full, for longer than any list of waits, and reads the refusal behind the open points', async () => {
    const refused = () => state({ status: 'unavailable', points: [point('P1')], held: [], open: ['P1'], note: '429 Too Many Requests: {"status":429}' });
    const { goal, calls } = await drive((call) => (call < 30 ? refused() : state({ points: [point('P1')], held: ['P1'], open: [] })), [point('P1')]);
    expect(calls).toBe(30);
    expect(goal).toMatchObject({ status: 'met' });
    expect(goal?.note).toBeUndefined();
  });

  it('stops for the person when waiting cannot help: no credit, or a check that always runs out of time', async () => {
    const broke = await drive(() => state({ status: 'unavailable', points: [], held: [], open: [], note: '429 insufficient_quota' }), [point('P1')]);
    expect(broke.goal).toMatchObject({ status: 'waiting' });
    const slow = await drive(() => state({ status: 'unavailable', points: [], held: [], open: [], note: 'The request timed out' }), [point('P1')]);
    expect(slow.calls).toBe(8);
    expect(slow.goal).toMatchObject({ status: 'waiting' });
  });

  it('does not take a request about rate limits for a full provider', async () => {
    const limited = { ...point('P1'), requirement: 'Answer 429 Too Many Requests after five tries.' };
    const { goal, calls } = await drive(() => state({ status: 'unavailable', points: [limited], held: [], open: ['P1'], note: 'The probe would not run.' }), [limited]);
    expect(calls).toBe(2);
    expect(goal).toMatchObject({ status: 'waiting' });
  });

  it('is met when a retry settles the check and every point holds', async () => {
    const { goal, calls } = await drive((call) => (call === 1 ? state({ status: 'unavailable', points: [point('P1')], held: [], open: ['P1'] }) : state({ points: [point('P1')], held: ['P1'], open: [] })), [point('P1')]);
    expect(calls).toBe(2);
    expect(goal).toMatchObject({ status: 'met' });
  });

  const fault = (id: string) => ({ point: point(id), probe: `call of ${id}`, shown: 's', evidence: 'e', why: `${id} is off.` });

  it('sends one complaint back three times, then leaves it for the person and does not count as met', async () => {
    const { goal, calls, sent } = await drive(() => state({ status: 'failed', points: [point('P1')], held: [], faults: [fault('P1')] }), [point('P1')]);
    expect(calls).toBe(4);
    expect(sent.filter((words) => words.includes('call of P1'))).toHaveLength(3);
    expect(goal).toMatchObject({ status: 'waiting' });
    expect(goal?.note).toMatch(/^Needs a look: Still said to be wrong after the agent looked at it again/);
    expect(goal?.note).toContain('P1 is off.');
    // A message of the person's starts the count again.
    expect(goal?.complaints).toBeUndefined();
  });

  it('sends one that rests on a sentence of a document back once', async () => {
    const fromDocument = { ...point('P1'), passage: 'The id is kept for an hour.' };
    const { goal, calls, sent } = await drive(() => state({ status: 'failed', points: [fromDocument], held: [], faults: [{ ...fault('P1'), point: fromDocument }] }), [fromDocument]);
    expect(calls).toBe(2);
    expect(sent.filter((words) => words.includes('call of P1'))).toHaveLength(1);
    expect(goal).toMatchObject({ status: 'waiting' });
    expect(goal?.note).toContain('P1 is off.');
  });

  it('goes on with the other complaints, without the one that was sent three times', async () => {
    const { goal, sent } = await drive((call) => (call < 4 ? state({ status: 'failed', held: [], faults: [fault('P1')] }) : call === 4 ? state({ status: 'failed', held: [], faults: [fault('P1'), fault('P2')] }) : state({})), [point('P1'), point('P2')]);
    expect(sent[3]).toContain('call of P2');
    expect(sent[3]).not.toContain('call of P1');
    expect(goal).toMatchObject({ status: 'met' });
  });

  it('counts afresh for a point that held in between', async () => {
    const wrong = () => state({ status: 'failed', held: [], faults: [fault('P1')] });
    const other = () => state({ status: 'failed', held: ['P1'], faults: [fault('P2')] });
    const { sent, goal } = await drive((call) => (call === 3 ? other() : call < 6 ? wrong() : state({})), [point('P1'), point('P2')]);
    expect(sent.filter((words) => words.includes('call of P1'))).toHaveLength(4);
    expect(goal).toMatchObject({ status: 'met' });
  });

  it('works on what the judge misses when only such a complaint is left', async () => {
    const { goal, sent } = await drive((call) => (call < 5 ? state({ status: 'failed', points: [point('P1')], held: [], faults: [fault('P1')] }) : state({ points: [point('P1')], held: ['P1'] })), [point('P1')], (call) => (call === 4 ? { met: false, reason: 'the README is missing' } : { met: true, reason: 'tests pass' }));
    expect(sent[3]).toContain('the README is missing');
    expect(sent[3]).not.toContain('P1 is off');
    expect(goal).toMatchObject({ status: 'met' });
  });

  it('is met, and says so, when nothing in the project can run the check', async () => {
    const { goal } = await drive(() => state({ status: 'no_runner', points: [], held: [], open: [], note: 'This kind of project has no test runner the independent check can use.' }), [point('P1')]);
    expect(goal).toMatchObject({ status: 'met' });
    expect(goal?.checks.at(-1)?.reason).toContain('Nothing here can run the independent check');
  });
});
