import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { removeRetainedHelpersOf } from '../helperRetain';
import { SubagentRunner, QUIET_AFTER_MS } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../tools/context';
import { TodoBoard } from '../todoBoard';
import { todoClaimTool, helperTodoUpdate } from '../tools/helperTools';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}
function finish(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}
function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

let tmpDir: string;
let runSeq = 0;
let runners: SubagentRunner[] = [];

beforeEach(async () => {
  // Helpers stay with their conversation, and every test here uses the same one.
  removeRetainedHelpersOf(['sess-1']);
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-talk-'));
  runners = [];
  mockedTurn.mockReset();
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  vi.useRealTimers();
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(todoBoard?: TodoBoard): CodeAgentContext {
  runSeq += 1;
  return {
    root: tmpDir,
    runId: `run-talk-${runSeq}`,
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    todoBoard,
  };
}

function runnerFor(parent: CodeAgentContext): SubagentRunner {
  const runner = new SubagentRunner(parent, SESSION, 'demo');
  runners.push(runner);
  parent.spawnSubagent = (request) => runner.spawn(request);
  return runner;
}

describe('a helper tells the main agent while it works (tell_main)', () => {
  it('a finding reaches the main agent once, and the helper carries on to its end', async () => {
    const release = gate();
    let helperTurns = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'NOTE-FIND')) throw new Error('unexpected model call');
      helperTurns += 1;
      if (helperTurns === 1) return turn({ toolCalls: [{ id: 'tm-1', name: 'tell_main', input: { kind: 'finding', text: 'FOUND-PARSER-BUG in parse.ts' } }] });
      await release.wait;
      return finish('NOTE-FIND done');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'NOTE-FIND look', background: true, timeoutMs: 60_000 });

    // The main agent is waiting when the finding arrives: the wait returns with it, and the helper is still working.
    const early = await runner.wait(undefined, { mode: 'all', timeoutMs: 5_000 });
    expect(early.text).toContain('FOUND-PARSER-BUG in parse.ts');
    expect(early.text).toContain('finding');
    expect(runner.views()[0]).toMatchObject({ id: 'h1', state: 'running', note: expect.objectContaining({ kind: 'finding' }) });

    // Given once: the next step does not repeat it.
    expect(runner.takeNotes()).not.toContain('FOUND-PARSER-BUG');

    release.open();
    const done = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5_000 });
    expect(done.text).toContain('NOTE-FIND done');
  });

  it('a question wakes a waiting main agent, and the helper is told to carry on on its own assumption', async () => {
    const release = gate();
    const seenToolResults: string[] = [];
    let helperTurns = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'NOTE-ASK')) throw new Error('unexpected model call');
      helperTurns += 1;
      const text = JSON.stringify(messages);
      if (helperTurns === 1) return turn({ toolCalls: [{ id: 'tm-q', name: 'tell_main', input: { kind: 'question', text: 'Use the v2 API or keep v1?', files: ['api.ts'] } }] });
      if (text.includes('Carry on with the most likely answer')) seenToolResults.push('carried-on');
      await release.wait;
      return finish('NOTE-ASK done');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'NOTE-ASK look', background: true, timeoutMs: 60_000 });
    const waited = await runner.wait(undefined, { mode: 'all', timeoutMs: 5_000 });
    expect(waited.text).toContain('Use the v2 API or keep v1?');
    expect(waited.text).toContain('Files: api.ts');
    expect(waited.text).toMatch(/question/);
    release.open();
    await runner.wait(['h1'], { mode: 'all', timeoutMs: 5_000 });
    await until(() => seenToolResults.length > 0 || runner.views()[0]?.state !== 'running');
    expect(runner.views()[0]?.state).toBe('done');
  });

  it('keeps a foreground helper\'s note for its report: the main agent waits for it and reads nothing before (hard benchmark plain-2)', async () => {
    let turns = 0;
    const told: string[] = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'NOTE-FG')) throw new Error('unexpected model call');
      turns += 1;
      const last = (messages as Array<{ toolResults?: Array<{ content: string }> }>).at(-1)?.toolResults?.[0]?.content;
      if (last) told.push(last);
      return turns === 1 ? turn({ toolCalls: [{ id: 'tm-fg', name: 'tell_main', input: { kind: 'blocker', text: 'piano is not defined at line 1055\nFAIL src/b.test.ts', files: ['guards.ts'] } }] }) : finish('NOTE-FG looked');
    });
    const runner = runnerFor(makeParent());
    const result = await runner.spawn({ role: 'explorer', task: 'NOTE-FG look' });
    expect(told[0]).toMatch(/Kept for the main agent, which is waiting for you/);
    expect(result.summary).toMatch(/What it reported while working:\n- piano is not defined at line 1055 FAIL src\/b\.test\.ts \(guards\.ts\)/);
    // Pasted output keeps to the note's own line: a line that opens with FAIL is read as a reviewer's verdict.
    expect(result.summary).not.toMatch(/^FAIL/m);
    expect(runner.views()).toEqual([]);
    expect(runner.takeNotes()).toBe('');
  });

  it('refuses a note with an unknown kind, and an empty one, without sending it', async () => {
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'NOTE-BAD')) throw new Error('unexpected model call');
      await release.wait;
      return finish('NOTE-BAD done');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'NOTE-BAD look', background: true, timeoutMs: 60_000 });
    expect(runner.tellMain('h1', { kind: 'chat', text: 'x' })).toMatchObject({ ok: false });
    expect(runner.tellMain('h1', { kind: 'chat', text: 'x' }).text).toMatch(/question, blocker or finding/);
    expect(runner.tellMain('h1', { kind: 'question', text: '   ' }).ok).toBe(false);
    expect(runner.views()[0]?.note).toBeUndefined();
    release.open();
  });
});

describe('a helper that goes quiet', () => {
  it('is marked quiet after five minutes with no step, told to the main agent once, and nothing is stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'QUIET-A')) throw new Error('unexpected model call');
      await release.wait;
      return finish('QUIET-A done');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'QUIET-A look', background: true, timeoutMs: 60 * 60_000 });
    vi.advanceTimersByTime(QUIET_AFTER_MS + 1_000);
    expect(runner.views()[0]).toMatchObject({ state: 'running', quietMinutes: 5 });
    const first = runner.takeNotes();
    expect(first).toContain('has had no step for 5 min');
    expect(first).toContain('Nothing has been stopped');
    expect(runner.takeNotes()).toBe('');
    // Still running: the quiet mark does not end it.
    expect(runner.views()[0]?.state).toBe('running');
    release.open();
    vi.useRealTimers();
    const done = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5_000 });
    expect(done.text).toContain('QUIET-A done');
  });

  it('a quiet helper does not wake or cut short a wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'QUIET-B')) throw new Error('unexpected model call');
      await release.wait;
      return finish('QUIET-B done');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'QUIET-B look', background: true, timeoutMs: 60 * 60_000 });
    let settled = false;
    const waiting = runner.wait(['h1'], { mode: 'all', timeoutMs: 60 * 60_000 }).then((result) => {
      settled = true;
      return result;
    });
    vi.advanceTimersByTime(QUIET_AFTER_MS + 1_000);
    await Promise.resolve();
    expect(settled).toBe(false);
    vi.useRealTimers();
    release.open();
    const text = (await waiting).text;
    expect(text).toContain('QUIET-B done');
  });
});

describe('the shared task list: claims, dependencies and release', () => {
  function board(): TodoBoard {
    const todo = new TodoBoard('run-claims');
    todo.write([
      { id: 't1', text: 'write the parser' },
      { id: 't2', text: 'write the tests', dependsOn: ['t1'] },
    ]);
    return todo;
  }
  const claimCtx = (todoBoard: TodoBoard, helperId: string) => ({ todoBoard, helperId, isSubagent: true }) as unknown as CodeAgentContext;
  const claimCall = (id: string) => ({ id: `c-${id}`, name: 'todo_claim', input: { id } });

  it('two helpers asking for the same item at once: exactly one gets it', () => {
    const todo = board();
    const results = [
      todoClaimTool(claimCall('t1') as never, claimCtx(todo, 'h1')),
      todoClaimTool(claimCall('t1') as never, claimCtx(todo, 'h2')),
    ];
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(results[1]?.content).toContain('claimed by h1');
    expect(todo.list().find((item) => item.id === 't1')?.owner).toBe('h1');
  });

  it('an item that waits on another open item is refused with what it waits for, then allowed once that is done', () => {
    const todo = board();
    const blocked = todoClaimTool(claimCall('t2') as never, claimCtx(todo, 'h1'));
    expect(blocked.isError).toBe(true);
    expect(blocked.content).toMatch(/waits for t1/);
    expect(todo.format()).toContain('[blocked: waits for t1]');
    todoClaimTool(claimCall('t1') as never, claimCtx(todo, 'h1'));
    expect(helperTodoUpdate({ id: 'c', name: 'todo_update', input: { id: 't1', done: true } }, claimCtx(todo, 'h1')).isError).toBeFalsy();
    expect(todoClaimTool(claimCall('t2') as never, claimCtx(todo, 'h2')).isError).toBeFalsy();
  });

  it('a helper cannot update an item it did not claim', () => {
    const todo = board();
    const refused = helperTodoUpdate({ id: 'c', name: 'todo_update', input: { id: 't1', done: true } }, claimCtx(todo, 'h1'));
    expect(refused.isError).toBe(true);
    expect(todo.list().find((item) => item.id === 't1')?.done).toBe(false);
  });

  it('a stopped helper gives its claim back, so another helper can take the item', async () => {
    const todo = board();
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'CLAIM-A')) throw new Error('unexpected model call');
      if (!JSON.stringify(messages).includes('Claimed t1')) {
        return turn({ toolCalls: [{ id: 'claim-1', name: 'todo_claim', input: { id: 't1' } }] });
      }
      await release.wait;
      return finish('CLAIM-A done');
    });
    const runner = runnerFor(makeParent(todo));
    await runner.spawn({ role: 'explorer', task: 'CLAIM-A look', background: true, timeoutMs: 60_000 });
    await until(() => todo.list().find((item) => item.id === 't1')?.owner === 'h1');
    expect(runner.stop('h1').ok).toBe(true);
    release.open();
    await runner.wait(['h1'], { mode: 'all', timeoutMs: 5_000 });
    expect(todo.list().find((item) => item.id === 't1')?.owner).toBeUndefined();
    expect(todoClaimTool(claimCall('t1') as never, claimCtx(todo, 'h2')).isError).toBeFalsy();
  });
});
