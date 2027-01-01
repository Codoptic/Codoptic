import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { GoalEvidence } from '../goalEvidence';
import { goalEvidence, judgeGoal } from '../goalJudge';
import { forgetSleep, lookAtClock } from '../macSleep';
import { resumeGoals } from '../goalResume';
import { goalDir, goalFromRequest, goalTimeLeft, loadGoal, loadRun, updateGoal } from '../goalStore';
import { loadSessionThread } from '../sessionThreadStore';
import { loadJournal } from '../loopJournal/store';
import { LONG_WORK_TURNS } from '../toolBudget';
import { STAGES } from '../loopJournal/journal';

// Goal mode: the person sets a finish condition, and a separate model decides whether it holds each time the agent stops.

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
const done = (summary = 'Done.') => call('attempt_completion', { success: true, completedOriginalRequest: true, summary });
const declare = () => call('declare_work', { kind: 'other' });
/** Enough turns of work for an ordinary run to become a mission. */
const longReads = async () => {
  await writeFile(path.join(root, 'README.md'), Array.from({ length: LONG_WORK_TURNS }, (_, at) => `line ${at + 1}\n`).join(''));
  return Array.from({ length: LONG_WORK_TURNS }, (_, at) => call('read_file', { path: 'README.md', startLine: at + 1 }));
};
const longWrites = () => Array.from({ length: LONG_WORK_TURNS }, (_, at) => write(`f${at + 1}.txt`, `${at + 1}\n`));

const verdict = (met: boolean, reason: string) => call('goal_verdict', { unmet: met ? [] : [1], reason });
const write = (file: string, content: string) => call('create_files', { files: [{ path: file, content, reason: 'x' }] });

const NEEDS_COMMAND = new Set(['Execute', 'Test', 'Revalidate']);

/** Walk an open journal so the scripted work can still finish. */
async function journalCloseTurn(messages: ChatMessage[]): Promise<AssistantTurn | null> {
  const journal = await loadJournal('s-goal');
  const round = journal.rounds.at(-1);
  if (!round || round.decision === 'complete') return null;
  if (round.decision) return call('loop_journal', { do: 'record', stage: 'Investigate', summary: 'Investigate: README.md and 1 file after the last round' });
  const due = STAGES.find((stage) => !round.entries.some((entry) => entry.stage === stage));
  if (due) {
    const lastCall = messages.at(-2)?.toolCalls?.[0]?.name;
    if (NEEDS_COMMAND.has(due) && lastCall !== 'run_command') {
      return call('run_command', { command: `echo ok-${due}`, description: 'Run a passing check' });
    }
    return call('loop_journal', {
      do: 'record',
      stage: due,
      summary: `${due}: README.md and 1 check recorded`,
      ...(due === 'Evaluate' || due === 'Audit' ? { findings: 0 } : {}),
      ...(due === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}),
    });
  }
  return call('loop_journal', { do: 'decide' });
}

/** Answers the agent's turns and the judge's from separate scripts, so their order between each other does not matter. */
function script(agent: AssistantTurn[], judge: AssistantTurn[], after: 'answer' | 'hang' = 'answer') {
  const seen: { agent: ChatMessage[][]; judge: ChatMessage[][] } = { agent: [], judge: [] };
  let closingJournal = false;
  mocked.mockImplementation(async (...args: unknown[]) => {
    const messages = args[1] as ChatMessage[];
    const offered = ((args[2] as Array<{ name: string }> | undefined) ?? []).map((tool) => tool.name);
    const last = (messages.at(-1)?.toolResults ?? []).map((item) => item.content).join('\n');
    // The build list is its own call. Answering it from the agent's script would steal the next write.
    if (offered.includes('list_build_files') && offered.every((name) => name === 'list_build_files')) return call('list_build_files', { files: [] });
    // The independent check, the page trial and the critics ask with their own tools. They must not consume the main script.
    if (offered.includes('points_to_check')) return call('points_to_check', { points: [] });
    if (offered.includes('where_demands_are')) return call('where_demands_are', { in_comments: false, words: '' });
    if (offered.includes('documents_to_follow')) return call('documents_to_follow', { documents: [], words: '' });
    if (offered.includes('read_result')) return call('read_result', { correct: '', correct_kind: 'other', found: '', verdict: 'cannot_tell', wrong_part: '', missing_part: '', why: 'not checked', stands: false });
    if (offered.includes('weigh_claim')) return call('weigh_claim', { input_valid: false, evidence_exact: false, working: 'none', claim_holds: false, why: 'not checked' });
    if (offered.includes('asked_to_change')) return call('asked_to_change', { about: 'none', asked: false, words: '' });
    if (offered.includes('rule_applies')) return call('rule_applies', { arguments: [], conditions: [], applies: false });
    if (offered.includes('report')) return call('report', { steps: 'none', seen: 'nothing to try', verdict: 'not_tried' });
    if (offered.includes('record_verdict')) return call('record_verdict', { verdict: 'pass', concern: '' });
    // A screenshot question offers no tools. The last reply after "stop after this step" also offers none, and that one is the agent's.
    if (!offered.length && messages.some((message) => message.images?.length)) return turn({ text: 'NO PICTURE', stopReason: 'end_turn' });
    // Helpers, writers, critics and the independent check are separate conversations. They must not consume the main script.
    if (JSON.stringify(messages).includes(' subagent ')) {
      const text = JSON.stringify(messages);
      const owned = /Your files, and only these: ([^"\\]+)/.exec(text)?.[1]?.trim();
      const wrote = (messages.at(-1)?.toolResults ?? []).some((item) => /Applied edits|already/.test(item.content));
      if (owned && !wrote && !text.includes(`Applied edits to: ${owned}`)) {
        const body = /write ([^.\s]+)/.exec(text)?.[1] === owned ? 'written by its writer\n' : undefined;
        if (body) return call('create_files', { files: [{ path: owned, content: body, reason: 'x' }] });
      }
      if (/test-writer|\.agent\/tests/.test(text) && !wrote) {
        return call('create_files', { files: [{ path: '.agent/tests/goal-check.test.ts', content: 'import { it, expect } from "vitest";\nit("holds", () => expect(true).toBe(true));\n', reason: 'check' }] });
      }
      return done(`${owned ?? 'the helper'} is finished.`);
    }
    // The checklist call comes before each verdict and takes nothing from the judge's script.
    if (offered.includes('goal_checklist')) return call('goal_checklist', { items: ['the condition'] });
    // Nor do the look-ups a goal starts from.
    if (offered.includes('things_to_look_up')) return call('none', {});
    const isJudge = offered.includes('goal_verdict');
    seen[isJudge ? 'judge' : 'agent'].push(JSON.parse(JSON.stringify(messages)));
    if (!isJudge) {
      // A successful edit is held once until the work is declared. Answer that hold without taking the next scripted turn.
      if (/declare the work first/.test(last)) return declare();
      if (/journal records a complete round/.test(last)) closingJournal = true;
      if (closingJournal) {
        const closing = await journalCloseTurn(messages);
        if (closing) return closing;
        closingJournal = false;
      }
    }
    const next = (isJudge ? judge : agent).shift();
    // The review after the goal is met asks the model too; a 'dead' server's model never answers.
    if (!next) return after === 'hang' ? new Promise<never>(() => {}) : done();
    return next;
  });
  return seen;
}

let dir: string;
let root: string;
const saved = { threads: process.env.CODE_SPACE_SESSION_THREAD_DIR, state: process.env.CODOPTIC_STATE_DIR, key: process.env.OPENAI_API_KEY };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-goal-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  mocked.mockReset();
});

afterEach(async () => {
  for (const [name, value] of [['CODE_SPACE_SESSION_THREAD_DIR', saved.threads], ['CODOPTIC_STATE_DIR', saved.state], ['OPENAI_API_KEY', saved.key]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A goal as the run opens it: its record names the run that drives it, as agentRuntime does before a check (G17). */
async function openedGoal(input: Parameters<(typeof import('../goalStore'))['createGoal']>[0]) {
  const { createGoal, updateGoal } = await import('../goalStore');
  const goal = await createGoal(input);
  await updateGoal(goal.sessionId, (record) => {
    record.runId = 'r';
  });
  return { ...goal, runId: 'r' };
}
const request = (content: string, extra: Record<string, unknown> = {}) => ({
  sessionId: 's-goal', projectRoot: root, projectName: 'p', messages: [{ role: 'user' as const, content }], mode: 'code' as const, model: 'test', providerId: 'openai' as const,
  apiKey: 'sk-test-secret-value', openTabs: [], toolBudget: 80, autonomy: 'full_access_local' as const, attachments: [], ...extra,
});
const goalEvents = (events: AgentSSEEvent[]) =>
  events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'goal.updated' ? [event.event.payload as { status: string; checkCount: number }] : []));
const typesOf = (events: AgentSSEEvent[]) => events.flatMap((event) => (event.type === 'structured_event' ? [event.event.type] : []));

describe('a run with a goal', () => {
  it('goes on until the separate check says the condition holds', async () => {
    const seen = script(
      [turn({ toolCalls: [{ id: 'declare', name: 'declare_work', input: { kind: 'other' } }, ...write('a.txt', 'a\n').toolCalls] }), done('Both files are written.'), done('Both files are written.'), write('b.txt', 'b\n'), done('Now both are.')],
      [verdict(false, 'b.txt was never written.'), verdict(true, 'Both writes succeeded.')],
    );
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/goal a.txt and b.txt both exist'), (event) => void events.push(event));
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toBe('b\n');
    expect(seen.judge).toHaveLength(2);
    // It is given what the tools returned, and the agent's words only as a claim.
    expect(seen.judge[0]![1]!.content).toMatch(/summary \(a claim\):\nBoth files are written\./);
    expect(seen.judge[0]![1]!.content).toMatch(/create_files \{.*a\.txt/);
    expect(JSON.stringify(seen.agent)).toMatch(/The goal is not met yet[\s\S]*b\.txt was never written/);
    expect(JSON.stringify(seen.agent)).toMatch(/still open: record Investigate next/);
    const goal = (await loadGoal('s-goal'))!;
    expect(goalEvents(events).map((item) => item.status)).toEqual(['active', 'active', 'met', 'met']);
    // Every point was shown: one last look before the end, and nothing changed in it, so the judge was not asked again.
    // No further look is forced once every point is shown (Q3.6): the judge's met verdict ends the goal.
    expect(JSON.stringify(seen.agent.at(-1))).not.toContain('take one look at the whole result');
    expect(await readFile(path.join(root, goal.mission!.file!), 'utf8')).toContain('Status: met');
    expect(typesOf(events).lastIndexOf('goal.updated')).toBeLessThan(typesOf(events).indexOf('run.completed'));
    expect(goal).toMatchObject({ status: 'met', checkCount: 2, condition: 'a.txt and b.txt both exist' });
    expect(goal.runStartedAt).toBeUndefined();
  }, 40_000);

  it('leaves a short successful edit as an ordinary run', async () => {
    script([declare(), write('a.txt', 'a\n'), done('Wrote a.txt.')], []);
    await new AgentRuntime().run(request('write a.txt'), () => undefined);
    expect(await loadGoal('s-goal')).toBeNull();
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a\n');
  }, 40_000);

  // 2 January 2027: two of nine real runs ended here, once from the check prepared ahead and once from the look for programs.
  it('goes on when the agent writes a package.json that does not parse, and puts it right', async () => {
    const program = "#!/usr/bin/env node\nexport function add(a, b) {\n  return a + b;\n}\nconsole.log(process.argv.slice(2).join(' '));\n";
    script([
      declare(),
      call('create_files', { files: [{ path: 'todo.mjs', content: program, reason: 'x' }, { path: 'package.json', content: '{\n  "type": "module"\n},', reason: 'x' }] }),
      write('a.txt', 'a\n'), write('b.txt', 'b\n'), write('c.txt', 'c\n'),
      call('create_files', { files: [{ path: 'package.json', content: '{\n  "type": "module"\n}\n', overwrite: true, reason: 'x' }] }),
      done('Written.'), done('Written.'), done('Written.'),
    ], []);
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('write todo.mjs'), (event) => void events.push(event));
    expect(JSON.stringify(events)).not.toContain('"phase":"failed"');
    expect(await readFile(path.join(root, 'c.txt'), 'utf8')).toBe('c\n');
  }, 40_000);

  it('turns long research with no file changes into a mission and keeps going until the check says it is met', async () => {
    const seen = script(
      [...(await longReads()), done('The README is read.'), done('The README is still the same.')],
      [verdict(false, 'The README has not been summarised.'), verdict(true, 'The README was read and summarised.')],
    );
    await new AgentRuntime().run(request('study the README until you can summarise it'), () => undefined);
    const goal = (await loadGoal('s-goal'))!;
    expect(goal).toMatchObject({ kind: 'goal', status: 'met' });
    expect(goal.mission?.file).toMatch(/\.codoptic\/missions\//);
    expect(JSON.stringify(seen.agent)).toMatch(/loop_journal/);
    expect((await loadJournal('s-goal')).rounds[0]).toMatchObject({ n: 1 });
    expect(seen.judge.length).toBeGreaterThanOrEqual(1);
  }, 40_000);

  it('turns long unattended work into a mission and keeps going until the check says it is met', async () => {
    const seen = script(
      [...(await longReads()), done('The README is read.'), done('The README is still the same.')],
      [verdict(false, 'The README has not been summarised.'), verdict(true, 'The README was read and summarised.')],
    );
    await new AgentRuntime().run(request('study the README until you can summarise it', { unattended: true }), () => undefined);
    const goal = (await loadGoal('s-goal'))!;
    expect(goal).toMatchObject({ kind: 'goal', status: 'met' });
    expect(goal.mission?.file).toMatch(/\.codoptic\/missions\//);
    expect(seen.judge.length).toBeGreaterThanOrEqual(1);
  }, 40_000);

  it('turns long ordinary work into a mission and keeps going until the check says it is met', async () => {
    const seen = script(
      [
        declare(),
        ...longWrites(),
        done('The files are written.'),
        write('i.txt', 'good\n'), done('The last file is written.'),
      ],
      [verdict(false, 'i.txt is missing.'), verdict(true, 'i.txt is there.')],
    );
    await new AgentRuntime().run(request('write the files and keep going until they are good'), () => undefined);
    const goal = (await loadGoal('s-goal'))!;
    expect(goal).toMatchObject({ kind: 'goal', status: 'met' });
    expect(goal.mission?.file).toMatch(/\.codoptic\/missions\//);
    expect(seen.judge.length).toBeGreaterThanOrEqual(1);
    expect(await readFile(path.join(root, 'i.txt'), 'utf8')).toBe('good\n');
  }, 40_000);

  it('shows the check what was done before long ordinary work became a mission', async () => {
    const seen = script(
      [
        declare(),
        ...longWrites(),
        done('The files are written.'),
      ],
      [verdict(true, 'All of them are there.')],
    );
    await new AgentRuntime().run(request('write the files'), () => undefined);
    expect((await loadGoal('s-goal'))!.status).toBe('met');
    const shown = String(seen.judge[0]!.at(-1)!.content);
    const evidence = shown.slice(shown.indexOf('Evidence, oldest first:'));
    expect(evidence).toContain('create_files');
    expect(evidence).toContain('f1.txt');
    expect(evidence).toContain(`f${LONG_WORK_TURNS}.txt`);
  }, 40_000);

  it('can begin as an ordinary run: the agent starts a mission, and the run goes on until it is met', async () => {
    const seen = script(
      [declare(), call('mission', { do: 'start', text: 'Keep improving a.txt until it is good', done_when: ['a.txt says good'] }), write('a.txt', 'bad\n'), done('Written.'), write('b.txt', 'good\n'), done('Good now.')],
      [verdict(false, 'It says bad.'), verdict(true, 'It says good.')],
    );
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('keep improving a.txt for hours'), (event) => void events.push(event));
    const goal = (await loadGoal('s-goal'))!;
    expect(goal).toMatchObject({ kind: 'goal', status: 'met', checklist: ['the condition', 'a.txt says good'] });
    expect(goal.runStartedAt).toBeUndefined();
    expect(JSON.stringify(seen.agent)).toContain('.codoptic/missions/');
    expect(seen.judge).toHaveLength(2);
    expect(await loadRun('s-goal')).toMatchObject({ status: 'done' });
  }, 40_000);

  it('is picked up again by the next message after an error ended its run (goal-long2)', async () => {
    mocked.mockRejectedValue(Object.assign(new Error('401 the key was refused'), { status: 401 }));
    await new AgentRuntime().run(request('build it', { goal: { condition: 'a.txt exists' } }), () => undefined).catch(() => undefined);
    const stopped = await loadGoal('s-goal');
    expect(stopped).toMatchObject({ status: 'waiting' });
    expect(stopped!.note).toMatch(/stopped on an error: .*Send a message to go on/);
    script([declare(), write('a.txt', 'x'), done()], [verdict(true, 'a.txt was written')]);
    await new AgentRuntime().run(request('go on'), () => undefined);
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'met', condition: 'a.txt exists' });
  }, 40_000);

  it('records a stop by the person and a time-out differently', async () => {
    for (const [reason, status] of [[undefined, 'stopped'], [new DOMException('t', 'TimeoutError'), 'out_of_time']] as const) {
      script([], [], 'hang');
      const stop = new AbortController();
      const running = new AgentRuntime().run(request('/goal x'), () => undefined, stop.signal);
      await vi.waitFor(() => expect(mocked).toHaveBeenCalled(), { timeout: 8000 });
      stop.abort(reason);
      await running;
      expect((await loadGoal('s-goal'))!.status).toBe(status);
      mocked.mockReset();
    }
  }, 30_000);

  it('says so, and sets no goal, when changes wait for the person', async () => {
    script([done()], [verdict(true, 'ok')]);
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/goal x', { autonomy: 'suggest_only' }), (event) => void events.push(event));
    expect(await loadGoal('s-goal')).toBeNull();
    expect(events.flatMap((event) => (event.type === 'agent_status' ? [event.status.title] : [])).join()).toMatch(/goal is not being checked.*Switch to Auto/);
  }, 20_000);

  it('never stores the key', async () => {
    script([done()], [verdict(true, 'ok')]);
    await new AgentRuntime().run(request('/goal x'), () => undefined);
    const [file] = (await readdir(goalDir())).filter((name) => name.endsWith('.json'));
    expect(await readFile(path.join(goalDir(), file!), 'utf8')).not.toContain('sk-test-secret-value');
  }, 40_000);
});

describe('a goal asked to stop after its step', () => {
  // Live, 26 December 2026: the model went on, the goal's check would have sent it back, and a stopped run could not be continued from the phone.
  it('stops though the model goes on, keeps its work, and can be continued', async () => {
    const { requestFinish } = await import('../finishRequest');
    const { readContinuation } = await import('../sessionContinuation');
    const look = () => call('list_files', { path: '.' });
    const seen = script([turn({ toolCalls: [{ id: 'declare', name: 'declare_work', input: { kind: 'other' } }, ...write('a.txt', 'a\n').toolCalls] }), look(), look(), look(), look(), turn({ text: 'a.txt is written. b.txt is left.' }), look()], [verdict(false, 'b.txt is missing')]);
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/goal a.txt and b.txt both exist'), (event) => {
      events.push(event);
      if (event.type === 'structured_event' && event.event.type === 'model.turn' && seen.agent.length === 2) requestFinish(event.event.runId!);
    });
    expect(seen.agent).toHaveLength(6);
    expect(seen.judge).toHaveLength(0);
    expect(typesOf(events)).toContain('run.cancelled');
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a\n');
    const runId = events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'run.created' ? [event.event.runId!] : []))[0]!;
    expect(await readContinuation('s-goal', runId)).toMatchObject({ runId });
    expect((await loadGoal('s-goal'))!.status).toBe('waiting');
  }, 20_000);
});

describe('a goal whose server stopped', () => {
  it('goes on in the same conversation, and the next message from the page still finds it', async () => {
    script([write('a.txt', 'a\n')], [], 'hang');
    const stop = new AbortController();
    const dead = new AgentRuntime().run(request('/goal a.txt and b.txt both exist'), () => undefined, stop.signal);
    await vi.waitFor(async () => expect((await loadSessionThread('s-goal', root))?.pendingChanges?.length).toBe(1), { timeout: 20_000 });
    const before = await loadGoal('s-goal');
    const thread = await loadSessionThread('s-goal', root);
    stop.abort();
    await dead;
    // What a dead server leaves: the goal still active and the thread as it was at the last turn.
    const { saveSessionThread } = await import('../sessionThreadStore');
    await saveSessionThread(thread!);
    await updateGoal('s-goal', (goal) => Object.assign(goal, { ...before, usedMs: 0 }));

    const seen = script([declare(), write('b.txt', 'b\n'), done()], [verdict(true, 'both there')]);
    expect(await resumeGoals(Date.now() + 1000)).toEqual(['s-goal']);
    await vi.waitFor(async () => expect((await loadGoal('s-goal'))!.status).toBe('met'), { timeout: 25_000 });
    const first = JSON.stringify(seen.agent[0]);
    expect(first).toContain('a.txt and b.txt both exist');
    expect(first).toContain('The server stopped part-way through');
    expect(await loadGoal('s-goal')).toMatchObject({ checkCount: 1 });
    expect((await loadGoal('s-goal'))!.runId).not.toBe(before!.runId);
    // The page never saw the restart's message: its second message is still a continuation, not a rewind.
    await vi.waitFor(async () => expect((await loadSessionThread('s-goal', root, 2))?.turns).toBe(2), { timeout: 5000 });
  }, 45_000);

  it('leaves alone a goal that ended, one with no time left, and one that keeps failing to start', async () => {
    script([done()], [verdict(true, 'ok')]);
    await new AgentRuntime().run(request('/goal x'), () => undefined);
    const run = vi.fn(async () => undefined);
    expect(await resumeGoals(Date.now() + 1000, run)).toEqual([]);
    await updateGoal('s-goal', (goal) => { goal.status = 'active'; goal.usedMs = goal.maxMs; });
    expect(await resumeGoals(Date.now() + 1000, run)).toEqual([]);
    expect((await loadGoal('s-goal'))!.status).toBe('out_of_time');
    await updateGoal('s-goal', (goal) => { goal.status = 'active'; goal.usedMs = 0; goal.restartsWithoutProgress = 0; });
    // Two tries without progress, then the person is asked (MAX_RESTARTS_WITHOUT_PROGRESS).
    for (let index = 0; index < 4; index += 1) await resumeGoals(Date.now() + 1000, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect((await loadGoal('s-goal'))!).toMatchObject({ status: 'waiting' });
  }, 40_000);
});

describe('waiting out a provider outage', () => {
  it('tries again from the same place, and gives any other failure a few tries before it passes it on', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const ok = { completed: true, success: true, summary: 's', stopReason: 'completed' as const };
    const down = Object.assign(new Error('all keys rate limited'), { status: 429 });
    const run = vi.fn().mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValue(ok);
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const input = { goal, loop: { run, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: true, reason: 'ok' }), waitUnitMs: 2 };
    expect(await driveToGoal(input)).toBe(ok);
    expect(run).toHaveBeenCalledTimes(3);
    run.mockReset().mockRejectedValue(new TypeError('a bug'));
    await expect(driveToGoal(input)).rejects.toThrow('a bug');
    expect(run).toHaveBeenCalledTimes(4);
    // Different faults are not one that keeps coming back.
    run.mockReset();
    for (const fault of ['a bug', 'another', 'a third', 'a fourth', 'a fifth']) run.mockRejectedValueOnce(new TypeError(fault));
    run.mockResolvedValue(ok);
    expect(await driveToGoal(input)).toBe(ok);
    expect(run).toHaveBeenCalledTimes(6);
  });

  // An unattended goal ended on these: NVIDIA answers 404 on every key while a deployment is down, and a long thread was refused with a 400.
  it('waits for a model that is gone for now, and starts afresh when the request itself is refused', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const ok = { completed: true, success: true, summary: 's', stopReason: 'completed' as const };
    const gone = Object.assign(new Error('Function not found for account'), { status: 404 });
    const refused = Object.assign(new Error('400 messages: Too big'), { status: 400 });
    const run = vi.fn();
    for (let i = 0; i < 6; i += 1) run.mockRejectedValueOnce(gone);
    run.mockRejectedValueOnce(refused).mockResolvedValue(ok);
    const startAfresh = vi.fn();
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const input = { goal, loop: { run, exportThread: () => [], startAfresh, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: true, reason: 'ok' }), waitUnitMs: 0.1 };
    expect(await driveToGoal(input)).toBe(ok);
    expect(run).toHaveBeenCalledTimes(8);
    expect(startAfresh).toHaveBeenCalledTimes(1);
    run.mockReset().mockRejectedValue(Object.assign(new Error('bad key'), { status: 401 }));
    await expect(driveToGoal(input)).rejects.toThrow('bad key');
    expect(run).toHaveBeenCalledTimes(1);
  });

  // QA pass 9: a provider that was down at check time ended the unattended run as "waiting".
  it('waits out an outage during the goal check too', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const ok = { completed: true, success: true, summary: 's', stopReason: 'completed' as const };
    mocked.mockReset();
    mocked.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 })).mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 })).mockResolvedValue(verdict(true, 'holds'));
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const input = { goal, loop: { run: async () => ok, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: { id: 'openai', model: 'gpt-5', apiKey: '' } as never, prompt: 'x', newBudget: () => ({}) as never, waitUnitMs: 2 };
    expect(await driveToGoal(input)).toBe(ok);
    expect(ctx.emitRuntime).toHaveBeenCalledWith('turn.retried', expect.objectContaining({ attempt: 1 }));
  });

  // A quota refusal does not clear by waiting: the goal stops with the reason rather than sleeping for its whole time.
  it('does not wait out a permanent quota refusal', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const quota = Object.assign(new Error('insufficient_quota: you exceeded your current quota'), { status: 429 });
    const run = vi.fn().mockRejectedValue(quota);
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const input = { goal, loop: { run, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: true, reason: 'ok' }), waitUnitMs: 1 };
    await expect(driveToGoal(input)).rejects.toThrow('insufficient_quota');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps trying through an outage of days, and tells the person once', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const down = Object.assign(new Error('gateway down'), { status: 503 });
    let tries = 0;
    const run = vi.fn(async () => {
      if ((tries += 1) < 34) throw down;
      return { completed: true, success: true, summary: 'done', stopReason: 'completed' as const };
    });
    const tellStuck = vi.fn(async () => undefined);
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    await driveToGoal({ goal, loop: { run, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: true, reason: 'ok' }), independent: (async () => null) as never, tellStuck, waitUnitMs: 1 });
    expect(run).toHaveBeenCalledTimes(34);
    expect(tellStuck).toHaveBeenCalledTimes(1);
    expect(tellStuck.mock.calls[0]).toEqual(['r', expect.stringMatching(/has not answered for 6 hours/)]);
  });

  it('waits when a free model has used its daily allowance', async () => {
    const { isOutage } = await import('../goalJudge');
    expect(isOutage(Object.assign(new Error('429 quota exceeded: free-models-per-day'), { status: 429 }))).toBe(true);
  });

  it('stops after a step when the person asked, without checking and going on', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const { requestFinish } = await import('../finishRequest');
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const run = vi.fn(async () => {
      requestFinish('r');
      return { completed: true, success: true, summary: 'half done', stopReason: 'completed' as const };
    });
    const judge = vi.fn(async () => ({ met: false, reason: 'half is missing' }));
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    await driveToGoal({ goal, loop: { run, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge, waitUnitMs: 1 });
    expect(judge).not.toHaveBeenCalled();
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'waiting', note: expect.stringMatching(/asked it to stop/) });
  });

  it('does not take "met" while the independent check finds a fault, and stops after its rounds', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'All 829 tests pass.', stopReason: 'completed' as const };
    const fault = { point: { id: 'P1', requirement: 'G major has one sharp.', example: 'a G scale', expected: '1' }, probe: 'x', shown: '7', evidence: 'The output has: 7', why: 'It says seven sharps.' };
    const state = (rounds: number, failed: boolean) => ({ mark: '', rounds, result: { status: failed ? 'failed' : 'passed', points: [fault.point], held: [], faults: failed ? [fault] : [], open: [], probes: {}, outputs: {} } });
    const drive = async (independent: (round: number) => unknown) => {
      const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
      let round = 0;
      const continueWith = vi.fn(async () => ok);
      const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
      await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: true, reason: 'tests pass' }), independent: (async () => independent((round += 1))) as never, waitUnitMs: 1 });
      return { continueWith, goal: await loadGoal('s-goal') };
    };
    const fixed = await drive((round) => state(round, round === 1));
    expect(fixed.continueWith).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fixed.continueWith.mock.calls[0])).toContain('It says seven sharps.');
    expect(fixed.goal).toMatchObject({ status: 'met', checks: [{ met: false }, { met: true }] });
  });

  it('is not met while a point the independent check could not settle has not been shown to the judge', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    // The points are the person's, so the model says each was asked for; a point no model answers about is dropped instead (Q3.6).
    mocked.mockResolvedValue(call('point_asked', { user_asked_for_it: true }));
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const points = ['One sharp.', 'Two sharps.', 'A tab clef.'].map((requirement, index) => ({ id: `P${index + 1}`, requirement, example: 'e', expected: 'x' }));
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const continueWith = vi.fn(async () => ok);
    const judged: Array<string[] | undefined> = [];
    const judge = async (_session: unknown, input: { checklist?: string[] }) => {
      judged.push(input.checklist);
      return input.checklist?.includes('A tab clef.') && judged.length < 3 ? { met: false, reason: 'A tab clef is not shown.' } : { met: true, reason: 'shown', checklist: ['The tests pass.'] };
    };
    const ctx = { runId: 'r', ledger: new Map(), agreedPoints: points, emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const independent = async () => ({ mark: '', rounds: 1, result: { status: 'passed', points, held: ['P1', 'P2'], faults: [], open: ['P3'], probes: {}, outputs: {} } });
    await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: judge as never, independent: independent as never, waitUnitMs: 0.01 });
    expect(judged).toEqual([undefined, ['The tests pass.', 'A tab clef.'], ['The tests pass.', 'A tab clef.']]);
    expect(JSON.stringify(continueWith.mock.calls[0])).toContain('A tab clef.');
    // Kept on the goal, so a restart or a later run judges the same list.
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'met', checklist: ['The tests pass.', 'A tab clef.'], checks: [{ met: false }, { met: false }, { met: true }] });
  });

  it('a comparison run never waits for the person on a point that could not settle: it ends, and says so', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const { withWritesHeld } = await import('../evalHold');
    mocked.mockResolvedValue(call('point_asked', { user_asked_for_it: true }));
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const points = [{ id: 'P1', requirement: 'One sharp.', example: 'e', expected: 'x' }];
    // The check could not run, so nothing settles the point: outside a comparison the goal waits for the person's word.
    const unavailable = async () => ({ mark: '', rounds: 1, result: { status: 'unavailable', points, held: [], faults: [], open: ['P1'], probes: {}, outputs: {} } });
    const drive = async (goalId: string) => {
      const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
      const ctx = { runId: 'r', ledger: new Map(), agreedPoints: points, emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
      const go = () => driveToGoal({ goal, loop: { run: async () => ok, continueWith: async () => ok, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: (async () => ({ met: true, reason: 'ok', checklist: [] })) as never, independent: unavailable as never, waitUnitMs: 1 } as never);
      await withWritesHeld(go, { trustedCopy: root });
      return goalId;
    };
    await drive('s-goal');
    expect((await loadGoal('s-goal'))!.status).toBe('failed');
    expect((await loadGoal('s-goal'))!.note).toContain('Not settled in the comparison');
  });

  it('does not send the agent back for an unsettled point the request never asked for', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const points = ["parseDuration('1h30m') returns 5400.", 'Digits with no unit are minutes.'].map((requirement, index) => ({ id: `P${index + 1}`, requirement, example: 'e', expected: 'x' }));
    let asked = 0;
    mocked.mockImplementation(async (...args: unknown[]) => {
      expect((args[2] as Array<{ name: string }>)[0]!.name).toBe('point_asked');
      expect(JSON.stringify(args[1])).toContain("Fix parseDuration('1h30m')");
      asked += 1;
      return call('point_asked', { user_asked_for_it: false });
    });
    const goal = await openedGoal({ condition: "Fix parseDuration('1h30m') so it returns 5400.", maxMs: 60_000, root, request: request('x') });
    const continueWith = vi.fn(async () => ok);
    const judge = async () => ({ met: true, reason: 'shown', checklist: ['The tests pass.'] });
    const ctx = { runId: 'r', ledger: new Map(), agreedPoints: points, emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const independent = async () => ({ mark: '', rounds: 1, result: { status: 'passed', points, held: ['P1'], faults: [], open: ['P2'], probes: {}, outputs: {} } });
    await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: { id: 'openai', model: 'test', apiKey: '' } as never, prompt: 'x', newBudget: () => ({}) as never, judge: judge as never, independent: independent as never, waitUnitMs: 0.01 });
    expect(asked).toBe(1);
    expect(continueWith).not.toHaveBeenCalled();
    const saved = await loadGoal('s-goal');
    expect(saved).toMatchObject({ status: 'met', checks: [{ met: true, reason: expect.stringContaining('the request does not ask for') }] });
    expect(saved!.checklist ?? []).not.toContain('Digits with no unit are minutes.');
  });

  it('does not pass on a verdict of the condition as one piece when it can still be taken apart', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const run = async (id: string, listAfter: number) => {
      let lists = 0;
      mocked.mockImplementation(async (...args: unknown[]) => {
        const names = (args[2] as Array<{ name: string }>).map((tool) => tool.name);
        if (names.includes('goal_checklist')) { lists += 1; return lists > listAfter ? call('goal_checklist', { items: ['a holds', 'b holds'] }) : turn({ text: 'no list', stopReason: 'end_turn' }); }
        return verdict(true, 'All shown.');
      });
      const continueWith = vi.fn(async () => ok);
      const goal = await openedGoal({ condition: 'a and b hold', maxMs: 60_000, root, request: { ...request('x'), sessionId: id } });
      const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
      await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: { id: 'openai', model: 'test', apiKey: '' } as never, prompt: 'x', newBudget: () => ({}) as never, independent: (async () => null) as never, waitUnitMs: 0.01 });
      return { goal: await loadGoal(id), continueWith, lists };
    };
    const never = await run('s-whole', Infinity);
    expect(never.goal).toMatchObject({ status: 'met', checks: [{ met: true, reason: expect.stringContaining('checked as a whole') }] });
    // The list comes at the driver's own, last try: the goal goes on until each part is shown.
    const late = await run('s-parts', never.lists - 1);
    expect(JSON.stringify(late.continueWith.mock.calls[0])).toContain('b holds');
    expect(late.goal).toMatchObject({ status: 'met', checklist: ['a holds', 'b holds'], checks: [{ met: false }, { met: true }] });
  });

  it.each([
    ['the agent then runs something', 2, 'met'],
    ['nothing is ever run', 99, 'waiting'],
  ])('shows a point the independent check left open only by something run: %s', async (_name, runsFrom, status) => {
    const { driveToGoal } = await import('../run/goalDriver');
    mocked.mockResolvedValue(call('point_asked', { user_asked_for_it: true }));
    const { GoalEvidence } = await import('../goalEvidence');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const points = ['One sharp.', 'A tab clef.'].map((requirement, index) => ({ id: `P${index + 1}`, requirement, example: 'e', expected: 'x' }));
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const evidence = await GoalEvidence.open(goal);
    let sent = 0;
    const continueWith = vi.fn(async (_message: string) => {
      sent += 1;
      if (sent >= runsFrom) evidence.note({ name: 'run_command', input: { command: 'npm test' } }, { content: 'tab clef ok' }, new Map());
      return ok;
    });
    const judge = async () => ({ met: true, reason: 'shown', checklist: ['The tests pass.'] });
    const ctx = { runId: 'r', ledger: new Map(), agreedPoints: points, goalEvidence: evidence, emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const independent = async () => ({ mark: '', rounds: 1, result: { status: 'passed', points, held: ['P1'], faults: [], open: ['P2'], probes: {}, outputs: {} } });
    await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: judge as never, independent: independent as never, waitUnitMs: 0.01 });
    const saved = await loadGoal('s-goal');
    expect(saved).toMatchObject({ status });
    expect(saved!.checks).toHaveLength(3);
    expect(continueWith.mock.calls[1]![0]).toContain('Nothing was run to show these points');
  });

  // 26 Dec 2026, the person: a goal ends when it is met, and nothing else gives it up.
  it('rests and asks for another way when it gets no further, tells the person once, and goes on', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    let checks = 0;
    const said: string[] = [];
    const tellStuck = vi.fn(async () => undefined);
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    await driveToGoal({ goal, loop: { run: async () => ok, continueWith: async (text: string) => (said.push(text), ok), exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: (checks += 1) > 6, reason: 'not yet' }), independent: (async () => null) as never, tellStuck, waitUnitMs: 0.01 });
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'met', checkCount: 7 });
    expect(said.filter((text) => /starting this again with a clear view/.test(text)).length).toBeGreaterThanOrEqual(2);
    expect(said[0]).not.toMatch(/starting this again with a clear view/);
    expect(tellStuck).toHaveBeenCalledTimes(1);
  });

  // 2 January 2027: an ordinary request, made a goal by its length, slept for 5, 15 and 30 minutes over one point of a check.
  it('ends ordinary work that became a goal by its length when another way did not help, without resting', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const said: string[] = [];
    const tellStuck = vi.fn(async () => undefined);
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const began = Date.now();
    // A rest here would be five real minutes.
    await driveToGoal({ goal, byLength: true, loop: { run: async () => ok, continueWith: async (text: string) => (said.push(text), ok), exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async () => ({ met: false, reason: 'the list is not sorted' }), independent: (async () => null) as never, tellStuck });
    expect(Date.now() - began).toBeLessThan(30_000);
    const saved = (await loadGoal('s-goal'))!;
    expect(saved).toMatchObject({ status: 'waiting', note: expect.stringContaining('the list is not sorted') });
    expect(saved.wait).toBeUndefined();
    // Another way was tried first.
    expect(said.filter((text) => /starting this again with a clear view/.test(text))).toHaveLength(1);
    expect(tellStuck).not.toHaveBeenCalled();
  });

  it('knows a request to go on until something is so from one that only says until', async () => {
    const { asksToGoOn } = await import('../run/goalDriver');
    for (const text of ['Keep going until all tests pass.', "don't stop until it builds", 'Work on this until the score is 90', 'Run this overnight', 'Work on it for three hours', 'keep trying, whatever it takes']) expect(asksToGoOn(text), text).toBe(true);
    for (const text of ['Hide the button until the form is valid.', 'Add a cache that holds a page for 2 hours.', 'Stop the timer when the page closes.', 'Fix the worker so it stops on SIGTERM', 'Show a spinner until the data loads']) expect(asksToGoOn(text), text).toBe(false);
  });

  it('is as stuck after a wake or a restart as it was before, and shows the judge its own record of the work', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const { GoalEvidence } = await import('../goalEvidence');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const evidence = await GoalEvidence.open(goal);
    evidence.note({ name: 'run_command', input: { command: 'npm test' } }, { content: 'proof from the first hour' }, new Map());
    const ctx = { runId: 'r', ledger: new Map(), goalEvidence: evidence, emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    const shown: Array<string | undefined> = [];
    // One check, then it sleeps: the count of checks without progress must not begin again each time.
    const oneCheck = async () => {
      const again = (await loadGoal('s-goal'))!;
      const failing = { name: 'edit_file', input: { path: `${shown.length}.ts` } };
      evidence.note(failing, { content: 'edit #2 has no replace string', isError: true }, new Map());
      await driveToGoal({ goal: again, loop: { run: async () => ok, continueWith: async () => ({ ...ok, stopReason: 'asleep' }), exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async (_session, given) => (shown.push(given.evidence), { met: false, reason: 'not yet' }), independent: (async () => null) as never, waitUnitMs: 0.01 });
      return (await loadGoal('s-goal'))!.stall;
    };
    expect(await oneCheck()).toMatchObject({ idle: 0, rests: 0 });
    expect(await oneCheck()).toMatchObject({ idle: 1, rests: 0 });
    expect(await oneCheck()).toMatchObject({ idle: 0, rests: 1 });
    expect(shown[0]).toContain('proof from the first hour');
  });

  // Mission 5, 26 December: "Task could not be completed." eighteen times, each answered with the same words.
  it('tells an agent that gave up which tests fail, and starts it again without its old attempts after the second time', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const gaveUp = { completed: true, success: false, summary: 'Task could not be completed.', stopReason: 'completed' as const };
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const said: string[] = [];
    const startAfresh = vi.fn();
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    let turn = 0;
    const loop = {
      run: async () => gaveUp, startAfresh, failingTests: () => 'the last test run (`npm test`) still fails: P15 round trip',
      continueWith: async (text: string) => (said.push(text), said.length < 3 ? gaveUp : { ...gaveUp, success: true, summary: 'Fixed.' }),
      exportThread: () => [{ role: 'assistant', content: '', toolCalls: Array.from({ length: (turn += 1) }, () => ({ id: 'a', name: 'read_file', input: {} })) }],
    };
    await driveToGoal({ goal, loop: loop as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: async (_session, input) => ({ met: input.summary === 'Fixed.', reason: input.summary === 'Fixed.' ? 'P15 holds: the round trip passes.' : 'P15 fails', checklist: ['P15'] }), independent: (async () => null) as never, waitUnitMs: 1 });
    expect(said).toHaveLength(3);
    expect(said[1]).toContain('P15 round trip');
    expect(said[1]).not.toContain('Task could not be completed');
    expect(startAfresh).toHaveBeenCalledTimes(1);
    expect(said.map((text) => /clear view/.test(text))).toEqual([false, true, false]);
  });

  it('does not ask the judge when the agent says itself that it has not finished', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = { ...(await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') })), checklist: ['x'] };
    const done = (success: boolean, summary: string) => ({ completed: true, success, summary, stopReason: 'completed' as const });
    const judge = vi.fn(async () => ({ met: true, reason: 'ok' }));
    const continueWith = vi.fn(async (_text: string) => done(true, 'Fixed.'));
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
    await driveToGoal({ goal, loop: { run: async () => done(false, 'The ties are still wrong.'), continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge, independent: (async () => null) as never, waitUnitMs: 1 });
    expect(judge).toHaveBeenCalledTimes(1);
    expect(continueWith.mock.calls[0]![0]).toContain('The ties are still wrong.');
  });

  // 26 Dec 2026: a goal stopped after two hours because one check came back unusable.
  it('goes on with the work when a check stays unusable, and never takes one as met', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 's', stopReason: 'completed' as const };
    const junk = turn({ text: '{"met": "yes"} Looks good to me!', stopReason: 'end_turn' });
    const drive = async () => {
      const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
      const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) };
      const said: string[] = [];
      const continueWith = async (text: string) => {
        said.push(text);
        mocked.mockReset().mockResolvedValue(verdict(true, 'holds'));
        return ok;
      };
      await driveToGoal({ goal, loop: { run: async () => ok, continueWith, exportThread: () => [], startAfresh: () => undefined, failingTests: () => '' } as never, ctx: ctx as never, options: {} as never, session: { id: 'openai', model: 'gpt-5', apiKey: '' } as never, prompt: 'x', newBudget: () => ({}) as never, independent: (async () => null) as never, waitUnitMs: 1 });
      return { ...(await loadGoal('s-goal')), said };
    };
    mocked.mockReset().mockResolvedValue(junk);
    const went = await drive();
    expect(went).toMatchObject({ status: 'met', checks: [{ met: false }, { met: true }] });
    expect(went.said[0]).toMatch(/gave no usable answer/);
    mocked.mockReset().mockResolvedValueOnce(junk).mockResolvedValueOnce(junk).mockResolvedValueOnce(junk).mockResolvedValueOnce(junk).mockResolvedValue(verdict(true, 'holds'));
    expect(await drive()).toMatchObject({ status: 'met' });
  });
});

describe('goal requests and evidence', () => {
  it('reads the condition from the field or the command, in Code mode only, within the time limit', () => {
    const messages = [{ role: 'user' as const, content: '/goal  all tests pass' }];
    expect(goalFromRequest({ messages, mode: 'code' })).toEqual({ condition: 'all tests pass', maxMs: 90 * 24 * 3_600_000 });
    expect(goalFromRequest({ messages, mode: 'plan' })).toBeNull();
    expect(goalFromRequest({ messages: [{ role: 'user', content: 'the /goal is x' }], mode: 'code' })).toBeNull();
    expect(goalFromRequest({ messages: [{ role: 'user', content: '/goalkeeper x' }], mode: 'code' })).toBeNull();
    expect(goalFromRequest({ messages, goal: { condition: 'y', maxHours: 0.5 }, mode: 'code' })).toEqual({ condition: 'y', maxMs: 1_800_000 });
  });

  it('keeps the newest calls when there are too many', () => {
    const messages: ChatMessage[] = Array.from({ length: 40 }, (_, index) => [
      { role: 'assistant' as const, content: '', toolCalls: [{ id: `${index}`, name: 'run_command', input: { command: `step-${index}` } }] },
      { role: 'tool' as const, content: '', toolResults: [{ toolCallId: `${index}`, content: 'x'.repeat(5000) }] },
    ]).flat();
    const evidence = goalEvidence(messages, 20_000);
    expect(evidence.length).toBeLessThan(21_000);
    expect(evidence).toContain('step-39');
    expect(evidence).not.toContain('step-1"');
    expect(evidence).toMatch(/^\(Earlier tool calls are left out\.\)/);
  });

  it('judges a checklist made from the condition and the files, and names what is not shown', async () => {
    mocked
      .mockResolvedValueOnce(call('goal_checklist', { items: ['a.js has tests', 'b.js has tests'] }))
      .mockResolvedValueOnce(call('goal_verdict', { unmet: [2], reason: 'Only a.js is covered.' }));
    const result = await judgeGoal({ id: 'openai', model: 'm', apiKey: '' }, { condition: 'every module has tests', request: '', summary: 'All pass.', filesChanged: [], messages: [], projectFiles: ['a.js', 'b.js'] });
    // The checklist is returned once, so the goal keeps it; the unmet item is named by its id, R2.
    expect(result).toEqual({ met: false, unmet: [2], reason: 'Only a.js is covered.\nNot shown yet:\n- R2. b.js has tests', checklist: ['a.js has tests', 'b.js has tests'] });
    const [list, judged] = mocked.mock.calls.map((args) => (args[1] as ChatMessage[])[1]!.content);
    expect(list).toContain('b.js');
    // The checklist is written before any evidence or claim is seen, so neither can shrink it.
    expect(list).not.toContain('All pass.');
    expect(judged).toContain('R2. b.js has tests');
  });

  it('accepts a verdict sent as text', async () => {
    mocked.mockResolvedValue(turn({ text: 'Here: {"unmet": [], "reason": "tests pass"}', stopReason: 'end_turn' }));
    expect(await judgeGoal({ id: 'openai', model: 'm', apiKey: '' }, { condition: 'c', request: '', summary: '', filesChanged: [], messages: [] })).toEqual({ met: true, reason: 'tests pass', unmet: [] });
  });

  it('counts the running time against the allowance', () => {
    expect(goalTimeLeft({ maxMs: 100, usedMs: 30, runStartedAt: 1000 } as never, 1050)).toBe(20);
  });

  it('does not count the time the computer slept', () => {
    const hour = 60 * 60_000;
    forgetSleep();
    for (const at of [10 * hour, 10 * hour + 20_000, 13 * hour, 13 * hour + 20_000]) lookAtClock(at);
    expect(goalTimeLeft({ maxMs: 10 * hour, usedMs: 0, runStartedAt: 9 * hour } as never, 14 * hour)).toBe(10 * hour - 2 * hour - 20_000);
    forgetSleep();
  });

  it('names a tool that keeps refusing the same thing, and nothing else', async () => {
    const evidence = await GoalEvidence.open({ sessionId: 'trouble', createdAt: 1 });
    const refuse = (tool: string, content: string) => evidence.note({ name: tool, input: { n: Math.random() } }, { content, isError: true }, new Map());
    refuse('edit_file', 'No match for the text at line 12.');
    refuse('edit_file', 'No match for the text at line 14.');
    expect(evidence.toolTrouble()).toBeNull();
    refuse('edit_file', 'No match for the text at line 9.');
    expect(evidence.toolTrouble()).toMatchObject({ tool: 'edit_file', times: 3 });
    evidence.note({ name: 'read_file', input: {} }, { content: 'text' }, new Map());
    expect(evidence.toolTrouble()).toBeNull();
    for (let i = 0; i < 4; i += 1) refuse('run_command', '2 tests failed');
    expect(evidence.toolTrouble()).toBeNull();
    await evidence.saved();
  });
});

describe('when a goal is done', () => {
  const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
  /** A loop whose every continuation is the same finished answer; `progress` says whether each round changed what the run did. */
  const drive = async (input: { judge: (round: number) => { met: boolean; reason: string }; mission?: Record<string, unknown>; prompt?: string; changes?: boolean; condition?: string; stopAfter?: number }) => {
    const { driveToGoal } = await import('../run/goalDriver');
    const goal = await openedGoal({ condition: input.condition ?? 'x', maxMs: 60_000, root, request: request('x') });
    let rounds = 0;
    let thread = 0;
    // A run that keeps going is stopped after `stopAfter` continuations, so a test never waits for ever.
    const stop = new AbortController();
    const continueWith = vi.fn(async (_message: string) => {
      if (continueWith.mock.calls.length >= (input.stopAfter ?? 1_000)) stop.abort();
      return ok;
    });
    const ctx = { runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined), mission: input.mission };
    const loop = { run: async () => ok, continueWith, startAfresh: () => undefined, failingTests: () => '', exportThread: () => (input.changes === false ? [] : Array.from({ length: (thread += 1) }, () => ({ role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read_file', input: {} }] }))) };
    await driveToGoal({ goal, loop: loop as never, ctx: ctx as never, options: {} as never, session: {} as never, prompt: input.prompt ?? 'x', newBudget: () => ({}) as never, judge: (async () => input.judge((rounds += 1))) as never, independent: (async () => null) as never, waitUnitMs: 1, signal: stop.signal });
    return { continueWith, rounds: () => rounds, goal: await loadGoal('s-goal') };
  };

  it('does not send back a finish whose checks say it is honestly done', async () => {
    const run = await drive({ judge: () => ({ met: true, reason: 'All 12 tests pass. No tests failed.' }) });
    expect(run.continueWith).not.toHaveBeenCalled();
    expect(run.goal).toMatchObject({ status: 'met' });
  });

  it('sends back a finish that says a check still fails, once, and then asks for a look', async () => {
    const run = await drive({ judge: () => ({ met: true, reason: '3 tests failed in the parser.' }) });
    expect(run.continueWith).toHaveBeenCalledTimes(1);
    expect(run.continueWith.mock.calls[0]![0]).toContain('The last check said: "3 tests failed in the parser."');
    expect(run.rounds()).toBe(2);
    expect(run.goal).toMatchObject({ status: 'waiting', doubts: 1, note: expect.stringMatching(/^Needs a look: .*3 tests failed/) });
  });

  it('quotes the person and names the check when their tests showed nothing, and sends back once', async () => {
    const mission = { check: async () => ({ problem: '', failed: [], shows: ['npm run test'], excused: [], askedForTests: true, askedQuote: 'Make the tests pass.' }), takeNews: () => '', before: async () => null, round: async () => undefined };
    const run = await drive({ judge: () => ({ met: true, reason: 'The parser is fixed.' }), mission, prompt: 'Make the tests pass.', condition: 'Make the tests pass.' });
    expect(run.continueWith.mock.calls[0]![0]).toContain('You asked: "Make the tests pass."');
    expect(run.continueWith.mock.calls[0]![0]).toContain('`npm run test`');
    expect(run.goal).toMatchObject({ status: 'waiting', note: expect.stringMatching(/^Needs a look/) });
  });

  it('ends met, and names what failed before the goal and was not counted', async () => {
    const mission = { check: async () => ({ problem: '', failed: [], shows: [], excused: ['npm run test'], askedForTests: false }), takeNews: () => '', before: async () => null, round: async () => undefined };
    const run = await drive({ judge: () => ({ met: true, reason: 'The parser is fixed.' }), mission });
    expect(run.continueWith).not.toHaveBeenCalled();
    expect(run.goal).toMatchObject({ status: 'met', note: expect.stringContaining('`npm run test`') });
  });

  it('counts the same failing reason as no progress even when the files change, and rests', async () => {
    const run = await drive({ judge: () => ({ met: false, reason: 'R1 not shown: the parser still rejects 1h.' }), stopAfter: 4 });
    // Three rounds with the same reason: the third is no progress, so the goal rests once.
    expect(run.goal!.stall).toMatchObject({ rests: 1, sig: expect.stringContaining('r1 not shown') });
    expect(run.continueWith).toHaveBeenCalledTimes(4);
  });

  it('does not count a failing reason that changes each time as no progress', async () => {
    let round = 0;
    const run = await drive({ judge: () => ({ met: false, reason: `R1 not shown: the parser still rejects ${(round += 1)} inputs.` }), stopAfter: 4 });
    expect(run.goal!.stall).toMatchObject({ rests: 0 });
    expect(run.goal!.note).toBeUndefined();
  });

  it('after a restart, a second doubtful finish waits for a look and is not sent back again', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const judge = async () => ({ met: true, reason: '3 tests failed in the parser.' });
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const ctx = () => ({ runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) });
    // The first run stops right after its one send-back, as a closed app or a restart would.
    const before = new AbortController();
    const firstSend = vi.fn(async () => {
      before.abort();
      return ok;
    });
    await driveToGoal({ goal, loop: { run: async () => ok, continueWith: firstSend, startAfresh: () => undefined, failingTests: () => '', exportThread: () => [] } as never, ctx: ctx() as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: judge as never, independent: (async () => null) as never, waitUnitMs: 1, signal: before.signal });
    expect(firstSend).toHaveBeenCalledTimes(1);
    expect(await loadGoal('s-goal')).toMatchObject({ doubts: 1 });
    // After the restart the goal is read back from the store, and its finish is doubtful again.
    const restarted = (await loadGoal('s-goal'))!;
    const secondSend = vi.fn(async () => ok);
    await driveToGoal({ goal: restarted, loop: { run: async () => ok, continueWith: secondSend, startAfresh: () => undefined, failingTests: () => '', exportThread: () => [] } as never, ctx: ctx() as never, options: {} as never, session: {} as never, prompt: 'x', newBudget: () => ({}) as never, judge: judge as never, independent: (async () => null) as never, waitUnitMs: 1 });
    expect(secondSend).not.toHaveBeenCalled();
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'waiting', doubts: 1, note: expect.stringMatching(/^Needs a look: .*3 tests failed/) });
  });

  it('runs no independent check when the person asked for nothing to be run, and says so', async () => {
    const { driveToGoal } = await import('../run/goalDriver');
    const ok = { completed: true, success: true, summary: 'Done.', stopReason: 'completed' as const };
    const goal = await openedGoal({ condition: 'x', maxMs: 60_000, root, request: request('x') });
    const independent = vi.fn(async () => null);
    const ctx = (personSaid: string[]) => ({ runId: 'r', ledger: new Map(), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined), personSaid });
    const loop = { run: async () => ok, continueWith: async () => ok, startAfresh: () => undefined, failingTests: () => '', exportThread: () => [] };
    const base = { goal, loop: loop as never, options: {} as never, session: { id: 'deepseek', model: 'm', apiKey: '' } as never, prompt: 'x', judge: (async () => ({ met: true, reason: 'The file reads as asked.' })) as never, independent: independent as never, newBudget: () => new (class { turnsUsed = 0; })() as never };
    await driveToGoal({ ...base, ctx: ctx(["Rename it. Don't run anything."]) as never });
    expect(independent).not.toHaveBeenCalled();
    expect(await loadGoal('s-goal')).toMatchObject({ status: 'met' });
  });
});
