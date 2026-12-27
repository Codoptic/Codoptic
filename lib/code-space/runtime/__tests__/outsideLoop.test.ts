// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OutsideAgent, OutsideOpen, OutsideSession, OutsideTurn } from '@/lib/agents/outside/types';
import { resetBudgetHoldsForTests, saveBudgetSettings } from '@/lib/analytics/budgets';
import { flushUsage, resetUsageForTests } from '@/lib/analytics/ledger';
import { asOwnCall, missedWords, OutsideLoop } from '../run/outsideLoop';
import { enqueueSteer } from '../steerQueue';
import { TodoBoard } from '../todoBoard';
import { ToolExecutor } from '../toolExecutor';
import type { CodeAgentContext } from '../tools/context';

let root: string;
let events: Array<Record<string, unknown>>;
let runtime: Array<{ type: string; payload: unknown }>;
let sent: string[];
let opened: OutsideOpen[];
let turns: Array<(open: OutsideOpen, session: { interrupted: boolean; steered: string[] }) => Promise<OutsideTurn>>;
let steerAnswer: 'now' | 'next';
let kept: string[];
const state = { interrupted: false, steered: [] as string[] };
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });

const agent: OutsideAgent = {
  id: 'codex', name: 'Codex',
  status: async () => ({ installed: true, signedIn: false, signInCommand: 'codex login' }),
  models: async () => [], allowance: async () => null,
  open: async (input) => {
    opened.push(input);
    const session: OutsideSession = {
      send: async (text) => { sent.push(text); input.onSignal({ type: 'session', id: 'conversation-1' }); return turns.shift()!(input, state); },
      steer: async (text) => { state.steered.push(text); return steerAnswer; },
      interrupt: async () => { state.interrupted = true; },
      answer: async () => undefined, close: async () => undefined,
    };
    return session;
  },
};

const context = (more: Partial<CodeAgentContext> = {}): CodeAgentContext => ({ root, runId: 'run-1', sessionId: 'session-1', autonomy: 'auto_safe_tools', ledger: new Map(), editFailures: new Map(), emit: async (event: Record<string, unknown>) => void events.push(event), emitRuntime: async (type: string, payload: unknown) => void runtime.push({ type, payload }), ...more }) as never;
const loop = (more: Partial<ConstructorParameters<typeof OutsideLoop>[1]> = {}) => new OutsideLoop(new ToolExecutor(), { agent, keep: async (id) => void kept.push(id), ...more });
const done = (text: string): OutsideTurn => ({ end: 'done', text });

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-outside-'));
  git('init', '-q');
  await writeFile(path.join(root, 'a.js'), 'one\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');
  [events, runtime, sent, opened, turns, kept] = [[], [], [], [], [], []];
  steerAnswer = 'now';
  Object.assign(state, { interrupted: false, steered: [] });
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('a run another agent does', () => {
  it('records what it changed, committed or not, and shows its steps as Codoptic shows its own', async () => {
    turns.push(async (open) => {
      open.onSignal({ type: 'text', text: 'Fixing it.', newMessage: true });
      open.onSignal({ type: 'tool_start', id: 't1', tool: 'Write', input: { file_path: path.join(root, 'b.js'), content: 'new\n' } });
      await writeFile(path.join(root, 'b.js'), 'new\n');
      open.onSignal({ type: 'tool_end', id: 't1', output: 'ok', failed: false });
      await writeFile(path.join(root, 'a.js'), 'two\n');
      git('add', 'a.js');
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'theirs');
      open.onSignal({ type: 'tool_start', id: 't2', tool: 'Bash', input: { command: 'npm test' } });
      open.onSignal({ type: 'tool_end', id: 't2', output: '3 passed', failed: false });
      return done('Both files are right.');
    });
    const ctx = context();
    const work = loop();
    work.seed('Codoptic rules', 'evidence and all', 'Fix a and add b');
    const result = await work.run(ctx, {} as never);
    expect(result).toEqual({ completed: true, success: true, summary: 'Both files are right.', stopReason: 'completed' });
    expect(ctx.ledger.get('a.js')).toMatchObject({ beforeContent: 'one\n', afterContent: 'two\n', existedBefore: true });
    expect(ctx.ledger.get('b.js')).toMatchObject({ beforeContent: '', afterContent: 'new\n', existedBefore: false });
    expect(ctx.passedChecks).toEqual(['npm test']);
    expect(events.filter((event) => event.type === 'tool_start').map((event) => [event.tool, event.input])).toEqual([['create_files', { files: [{ path: 'b.js', content: 'new\n' }] }], ['run_command', { command: 'npm test' }]]);
    expect(sent[0]).toContain('Fix a and add b');
    expect(sent[0]).not.toContain('evidence and all');
    expect(kept.at(-1)).toBe('conversation-1');
    expect(opened[0]).toMatchObject({ cwd: root, access: 'guarded' });
  });

  it('puts its plan on the run’s task list as Codoptic’s own list is, hides a to-do step, and keeps the last whole list when one is malformed', async () => {
    turns.push(async (open) => {
      open.onSignal({ type: 'todos', items: [{ text: 'Read it', state: 'in_progress' }, { text: 'Fix it', state: 'pending' }] });
      open.onSignal({ type: 'tool_start', id: 'w1', tool: 'todo_write', input: { todos: [] } });
      open.onSignal({ type: 'tool_end', id: 'w1', output: 'ok', failed: false });
      open.onSignal({ type: 'todos', items: [{ text: 'Read it', state: 'done' }, { text: 'Fix it', state: 'done' }] });
      open.onSignal({ type: 'todos', items: [{ text: 'Read it', state: 'done' }, { text: '', state: 'done' }] });
      return done('Done.');
    });
    const board = new TodoBoard('run-1');
    const work = loop();
    work.seed('', 'x', 'Fix it');
    expect(await work.run(context({ todoBoard: board }), {} as never)).toMatchObject({ completed: true, success: true });
    expect(board.list().map((item) => [item.text, item.done])).toEqual([['Read it', true], ['Fix it', true]]);
    expect(events.filter((event) => event.type === 'todo_created').map((event) => event.todo)).toEqual([
      { id: 'todo:run-1:1', text: 'Read it', done: false },
      { id: 'todo:run-1:2', text: 'Fix it', done: false },
      { id: 'todo:run-1:1', text: 'Read it', done: true },
      { id: 'todo:run-1:2', text: 'Fix it', done: true },
    ]);
    expect(events.filter((event) => event.type === 'todo_updated')).toEqual([
      { type: 'todo_updated', todoId: 'todo:run-1:1', done: true },
      { type: 'todo_updated', todoId: 'todo:run-1:2', done: true },
    ]);
    expect(events.filter((event) => event.type === 'tool_start')).toEqual([]);
    expect(events.filter((event) => event.type === 'tool_result')).toEqual([]);
  });

  it('gives a message to the agent while it works, or as its next one when it cannot read it then', async () => {
    for (const [answer, expected] of [['now', 1], ['next', 2]] as const) {
      steerAnswer = answer;
      sent = [];
      turns = [async () => { enqueueSteer('run-1', 'use tabs', 'steer'); await new Promise((resolve) => setTimeout(resolve, 20)); return done('First.'); }, async () => done('With tabs.')];
      const work = loop();
      work.seed('', 'x', 'Write it');
      await work.run(context(), {} as never);
      expect(sent).toHaveLength(expected);
      if (answer === 'next') expect(sent[1]).toBe('use tabs');
      expect(state.steered).toContain('use tabs');
    }
  });

  it('stops for the person when it asks, when its allowance is gone and when it is not signed in', async () => {
    const work = loop();
    work.seed('', 'x', 'Do it');
    turns.push(async (open) => { open.onSignal({ type: 'ask', ask: { id: 'q', kind: 'question', title: 'Which?', options: ['A', 'B'] } }); return { end: 'stopped', text: '' }; });
    const ctx = context();
    expect((await work.run(ctx, {} as never)).stopReason).toBe('awaiting_user');
    expect(ctx.planClarification?.questions[0]).toMatchObject({ question: 'Which?', choices: ['A', 'B'] });
    expect(state.interrupted).toBe(true);
    turns.push(async () => ({ end: 'failed', text: 'Try again at 11 pm.', cause: 'allowance_used' }));
    expect(await work.continueWith('go on', context(), {} as never)).toMatchObject({ stopReason: 'budget_used', summary: 'Codex has used up its allowance. Try again at 11 pm.' });
    turns.push(async () => ({ end: 'failed', text: 'no', cause: 'signed_out' }));
    expect((await work.continueWith('go on', context(), {} as never)).summary).toContain('`codex login`');
  });

  it('says the same again after an outage, which the run waits out', async () => {
    const work = loop();
    work.seed('', 'x', 'Do it');
    turns.push(async () => ({ end: 'failed', text: 'Overloaded', cause: 'outage' }), async () => done('Done.'));
    await expect(work.run(context(), {} as never)).rejects.toMatchObject({ status: 503 });
    expect((await work.run(context(), {} as never)).summary).toBe('Done.');
    expect(sent[1]).toContain('Do it');
  });

  it('goes on in its own conversation, told what was said meanwhile', async () => {
    turns.push(async () => done('Yes.'));
    const work = loop({ resume: 'conversation-0', missed: missedWords([{ role: 'user', content: 'Make it blue' }, { role: 'system', content: 'secret' }, { role: 'assistant', content: 'It is blue.' }]) });
    work.importThread([{ role: 'system', content: 's' }, { role: 'user', content: 'Make it blue' }]);
    work.appendUserMessage('Now red');
    await work.run(context(), {} as never);
    expect(opened[0]?.resume).toBe('conversation-0');
    expect(sent[0]).toContain('The person: Make it blue\n\nThe agent: It is blue.');
    expect(sent[0]).not.toContain('secret');
    expect(sent[0]!.endsWith('Now red')).toBe(true);
  });

  it('hands pictures over as files', async () => {
    turns.push(async () => done('A cat.'));
    const work = loop();
    work.seed('', 'x', 'What is it?');
    work.attachUserImages([{ mediaType: 'image/png', data: Buffer.from('picture').toString('base64') }]);
    await work.run(context(), {} as never);
    const file = /(\/\S+picture-1\.png)/.exec(sent[0]!)![1]!;
    expect(await readFile(file, 'utf8')).toBe('picture');
    await rm(path.dirname(file), { recursive: true });
  });
});

describe('an outside call in Codoptic’s words', () => {
  it('covers the four programs', () => {
    expect(asOwnCall('run_command', { CommandLine: 'ls' }, '/p')).toEqual({ name: 'run_command', input: { command: 'ls' } });
    expect(asOwnCall('shell', { command: 'ls', workdir: '/p' }, '/p')).toEqual({ name: 'run_command', input: { command: 'ls' } });
    expect(asOwnCall('edit_file', { paths: ['/p/a.ts'] }, '/p')).toEqual({ name: 'edit_file', input: { edits: [{ path: 'a.ts' }] } });
    // Only the file is named: no empty before and after is made up.
    expect(asOwnCall('write_file', { Path: '/p/a.ts' }, '/p')).toEqual({ name: 'edit_file', input: { edits: [{ path: 'a.ts' }] } });
    expect(asOwnCall('replace_file_content', { Path: '/p/a.ts' }, '/p')).toEqual({ name: 'edit_file', input: { edits: [{ path: 'a.ts' }] } });
    expect(asOwnCall('Edit', { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' }, '/p')).toEqual({ name: 'edit_file', input: { edits: [{ path: 'a.ts', search: 'a', replace: 'b' }] } });
    expect(asOwnCall('Read', { file_path: '/else/a.ts' }, '/p')).toEqual({ name: 'read_file', input: { path: '/else/a.ts' } });
    expect(asOwnCall('mcp__x__y', { q: 1 }, '/p')).toEqual({ name: 'mcp__x__y', input: { q: 1 } });
  });
});

describe('a message the other agent may not have received', () => {
  const run = async (turn: (open: OutsideOpen) => OutsideTurn) => {
    const heard: boolean[] = [];
    turns.push(async (open) => turn(open));
    const work = loop({ keep: async (_id, reached) => void heard.push(reached) });
    work.seed('r', 'e', 'Fix it');
    await work.run(context(), {} as never);
    return heard.at(-1);
  };

  it('is told again after a sign-out, a used-up plan or a turn that failed at once', async () => {
    expect(await run(() => ({ end: 'failed', text: 'no', cause: 'signed_out' }))).toBe(false);
    expect(await run(() => ({ end: 'failed', text: 'no', cause: 'allowance_used' }))).toBe(false);
    expect(await run(() => ({ end: 'failed', text: 'no', cause: 'other' }))).toBe(false);
  });

  it('is not told again once it was at work on it', async () => {
    expect(await run(() => done('Fixed.'))).toBe(true);
    expect(await run((open) => { open.onSignal({ type: 'text', text: 'On it.', newMessage: true }); return { end: 'failed', text: 'broke', cause: 'other' }; })).toBe(true);
  });
});

describe('a token limit when the person chose no model', () => {
  it('stops at the limit of the model the agent says it answers with', async () => {
    resetUsageForTests();
    saveBudgetSettings({ on: true, standard: { day: 100 }, models: {}, agents: {} });
    try {
      turns.push(async (open) => {
        open.onSignal({ type: 'usage', usage: { model: 'their-model-of-this-test', inputTokens: 150, outputTokens: 0 } });
        flushUsage();
        return done('One step.');
      });
      const work = loop();
      work.seed('r', 'e', 'Do it');
      expect(await work.run(context(), {} as never)).toMatchObject({ stopReason: 'budget_used', summary: expect.stringContaining('their-model-of-this-test') });
      expect(state.interrupted).toBe(true);
    } finally {
      saveBudgetSettings({ on: false, standard: {}, models: {}, agents: {} });
      resetBudgetHoldsForTests();
      resetUsageForTests();
    }
  });
});
