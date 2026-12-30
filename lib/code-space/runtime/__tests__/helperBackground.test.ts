import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { removeRetainedHelpersOf } from '../helperRetain';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { ToolBudget } from '../toolBudget';
import { clearSteerQueue, enqueueSteer } from '../steerQueue';
import { helperTimeoutMs, spawnSubagentTool, waitSubagentsTool } from '../tools/planTools';
import type { ToolHost } from '../tools/host';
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
const NEVER = (): Promise<AssistantTurn> => new Promise<AssistantTurn>(() => undefined);

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

function finish(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}

function read(file: string): AssistantTurn {
  return turn({ toolCalls: [{ id: `read-${file}`, name: 'read_file', input: { path: file } }] });
}

/** A gate a test opens when it is ready for a model call to return. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** The helper's first message holds its task, so the task's marker tells the scripted model which helper is calling. */
function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

let tmpDir: string;
let runSeq = 0;
let runtimeEvents: Array<{ type: string; payload: unknown }>;
let runners: SubagentRunner[] = [];

beforeEach(async () => {
  // Helpers stay with their conversation, and every test here uses the same one.
  removeRetainedHelpersOf(['sess-1']);
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-bg-'));
  runtimeEvents = [];
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(signal?: AbortSignal): CodeAgentContext {
  runSeq += 1;
  return {
    root: tmpDir,
    runId: `run-bg-${runSeq}`,
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async (type, payload) => {
      runtimeEvents.push({ type, payload });
    },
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
    signal,
  };
}

function runnerFor(parent: CodeAgentContext, options: ConstructorParameters<typeof SubagentRunner>[3] = {}): SubagentRunner {
  const runner = new SubagentRunner(parent, SESSION, 'demo', options);
  runners.push(runner);
  parent.spawnSubagent = (request) => runner.spawn(request);
  return runner;
}

describe('background helpers: start, wait and concurrency', () => {
  it('returns the helper id at once, and the main agent goes on while the helper works', async () => {
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'SLOW-A')) {
        await release.wait;
        return finish('A finished');
      }
      throw new Error('unexpected model call');
    });
    const runner = runnerFor(makeParent());
    const started = await runner.spawn({ role: 'explorer', task: 'SLOW-A look', background: true, timeoutMs: 60_000 });
    expect(started).toMatchObject({ helperId: 'h1', background: true, success: true });
    expect(started.summary).toContain('Started in the background as h1');
    expect(runner.views()).toEqual([expect.objectContaining({ id: 'h1', state: 'running', reported: false })]);

    release.open();
    const waited = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(waited.ok).toBe(true);
    expect(waited.text).toContain('A finished');
    expect(waited.text).toContain('helper="h1"');
    expect(runner.views()[0]).toMatchObject({ state: 'done', reported: true });
  });

  it('runs two background helpers at the same time and collects both', async () => {
    const a = gate();
    const b = gate();
    const started: string[] = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'SLOW-A')) {
        started.push('A');
        await a.wait;
        return finish('A finished');
      }
      if (marked(messages, 'SLOW-B')) {
        started.push('B');
        await b.wait;
        return finish('B finished');
      }
      throw new Error('unexpected model call');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'SLOW-A look', background: true });
    await runner.spawn({ role: 'explorer', task: 'SLOW-B look', background: true });
    await until(() => started.length === 2);
    expect(started).toEqual(['A', 'B']);
    expect(runner.views().map((view) => view.state)).toEqual(['running', 'running']);

    b.open();
    a.open();
    const waited = await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(waited.text).toContain('A finished');
    expect(waited.text).toContain('B finished');
  });

  it('gives a retried call the helper it already started, with no second copy', async () => {
    mockedTurn.mockResolvedValue(finish('once'));
    const runner = runnerFor(makeParent());
    const first = await runner.spawn({ role: 'explorer', task: 'FAST-R look', background: true, callId: 'call-1' });
    const again = await runner.spawn({ role: 'explorer', task: 'FAST-R look', background: true, callId: 'call-1' });
    expect(again.helperId).toBe(first.helperId);
    expect(again.summary).toContain('was not started again');
    await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(mockedTurn).toHaveBeenCalledTimes(1);
    expect(runner.views()).toHaveLength(1);
  });

  it('has any number of helpers at work at once', async () => {
    mockedTurn.mockImplementation(NEVER);
    const runner = runnerFor(makeParent());
    const started = await Promise.all(Array.from({ length: 150 }, (_, i) => runner.spawn({ role: 'explorer', task: `STUCK-${i} look`, background: true })));
    expect(started.every((result) => result.success)).toBe(true);
    expect(runner.views().filter((view) => view.state === 'running')).toHaveLength(150);
    runner.dispose();
  });

  it('keeps helper tools away from helpers: they cannot spawn, wait, message or stop', async () => {
    mockedTurn.mockResolvedValue(finish('done'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'FAST-T look' });
    const names = (mockedTurn.mock.calls[0]?.[2] ?? []).map((tool) => tool.name);
    expect(names).not.toContain('spawn_subagent');
    expect(names).not.toContain('wait_subagents');
    expect(names).not.toContain('message_subagent');
    expect(names).not.toContain('stop_subagent');
    expect(names).not.toContain('session_move');
    expect(names).not.toContain('session_rename');
  });

  it('tells a helper that wait_for stays in place, not that it can sleep for weeks', async () => {
    mockedTurn.mockResolvedValue(finish('done'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'FAST-W look' });
    const wait = (mockedTurn.mock.calls[0]?.[2] ?? []).find((tool) => tool.name === 'wait_for');
    expect(wait?.description).toMatch(/up to 4 minutes/);
    expect(wait?.description).not.toMatch(/minutes to weeks/);
  });
});

describe('background helpers: stop, time limit and failure', () => {
  it('stops a helper with stop_subagent; it ends and reports what it had done', async () => {
    mockedTurn.mockImplementation(NEVER);
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'STUCK-S look', background: true });
    expect(runner.stop('h1')).toMatchObject({ ok: true });
    const waited = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(runner.views()[0]).toMatchObject({ state: 'stopped' });
    expect(waited.text).toContain('The main agent stopped it.');
    expect(runner.stop('h1').ok).toBe(false);
  });

  it('ends a helper at its time limit with the work it had done so far', async () => {
    mockedTurn.mockImplementation(NEVER);
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'STUCK-T look', background: true, timeoutMs: 40 });
    const waited = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(runner.views()[0]).toMatchObject({ state: 'timed_out', timeoutSeconds: 0 });
    expect(waited.text).toContain('reached its time limit');
  });

  it('a helper that fails does not fail the run or stop its sibling', async () => {
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'BOOM-E')) throw new Error('provider down');
      if (marked(messages, 'GOOD-F')) return finish('F finished');
      throw new Error('unexpected model call');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'BOOM-E look', background: true });
    await runner.spawn({ role: 'explorer', task: 'GOOD-F look', background: true });
    const waited = await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(waited.ok).toBe(true);
    const states = runner.views().map((view) => view.state);
    expect(states).toEqual(['failed', 'done']);
    expect(waited.text).toContain('F finished');
  });

  it('stops every background helper when the run stops', async () => {
    mockedTurn.mockImplementation(NEVER);
    const stop = new AbortController();
    const runner = runnerFor(makeParent(stop.signal));
    await runner.spawn({ role: 'explorer', task: 'STUCK-X look', background: true });
    await runner.spawn({ role: 'explorer', task: 'STUCK-Y look', background: true });
    stop.abort();
    await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(runner.views().map((view) => view.state)).toEqual(['stopped', 'stopped']);
  });

  it('stops every background helper when the run ends (dispose)', async () => {
    mockedTurn.mockImplementation(NEVER);
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'STUCK-D look', background: true });
    runner.dispose();
    await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(runner.views()[0]?.state).toBe('stopped');
  });

  it('has no time limit unless the call names one', () => {
    expect(helperTimeoutMs(undefined)).toBeUndefined();
    expect(helperTimeoutMs(5)).toBe(30_000);
    expect(helperTimeoutMs(99_999)).toBe(99_999_000);
  });

  it('ends a foreground helper at its time limit with the work it had done so far', async () => {
    mockedTurn.mockImplementation(NEVER);
    const runner = runnerFor(makeParent());
    const result = await runner.spawn({ role: 'explorer', task: 'STUCK-F look', timeoutMs: 40 });
    expect(result.success).toBe(false);
    expect(result.summary).toContain('reached its time limit');
    expect(runner.views()).toEqual([]);
  });

  it('passes timeout_seconds on a foreground spawn', async () => {
    const parent = makeParent();
    const spawned: Array<{ timeoutMs?: number; background?: boolean }> = [];
    parent.spawnSubagent = async (request) => {
      spawned.push({ timeoutMs: request.timeoutMs, background: request.background });
      return { role: 'explorer', summary: 'ok', success: true, toolCalls: 0 };
    };
    const started = await spawnSubagentTool({} as ToolHost, { id: 'c1', name: 'spawn_subagent', input: { role: 'explorer', task: 'look', timeout_seconds: 45 } }, parent);
    expect(started.isError).toBeFalsy();
    expect(spawned).toEqual([{ timeoutMs: 45_000, background: undefined }]);
  });
});

describe('background helpers: file ownership', () => {
  it('refuses the main agent edit to a file a running helper owns, and allows it once the helper ends', async () => {
    const hold = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'OWN-G')) {
        await hold.wait;
        return finish('G finished');
      }
      throw new Error('unexpected model call');
    });
    const parent = makeParent();
    const runner = runnerFor(parent);
    await runner.spawn({ role: 'implementer', task: 'OWN-G write owned.ts', ownedFiles: ['owned.ts'], background: true });
    expect(parent.heldByHelper?.('owned.ts')).toContain('helper h1');
    expect(parent.heldByHelper?.('./owned.ts')).toContain('helper h1');
    expect(parent.heldByHelper?.('other.ts')).toBeUndefined();

    const executor = new ToolExecutor(createDefaultToolRegistry(), new PermissionManager());
    const refused = await executor.execute({ id: 'e1', name: 'edit_file', input: { edits: [{ path: 'owned.ts', search: 'a', replace: 'b', reason: 'test' }] } }, parent);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('is being written by helper h1');
    expect(refused.content).toContain('wait_subagents');

    hold.open();
    await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(parent.heldByHelper?.('owned.ts')).toBeUndefined();
  });

  it('stops a background writer queued behind another writer: it leaves the queue and never starts', async () => {
    const one = gate();
    const events: string[] = [];
    let oneCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'WRITE-ONE')) {
        oneCalls += 1;
        if (oneCalls === 1) {
          events.push('one start');
          await one.wait;
          return turn({ toolCalls: [{ id: 'w1', name: 'create_files', input: { files: [{ path: 'shared.ts', content: 'export const one = 1;\n' }] } }] });
        }
        events.push('one end');
        return finish('one done');
      }
      if (marked(messages, 'WRITE-TWO')) {
        events.push('two start');
        return finish('two done');
      }
      throw new Error('unexpected model call');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'implementer', task: 'WRITE-ONE', ownedFiles: ['shared.ts'], background: true });
    await runner.spawn({ role: 'implementer', task: 'WRITE-TWO', ownedFiles: ['shared.ts'], background: true });
    await until(() => events.includes('one start'));
    expect(runner.stop('h2')).toMatchObject({ ok: true });
    await runner.wait(['h2'], { mode: 'all', timeoutMs: 5000 });
    expect(runner.views().find((view) => view.id === 'h2')).toMatchObject({ state: 'stopped' });
    one.open();
    await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(events).toEqual(['one start', 'one end']);
  });

  it('runs two background writers of one file one after the other, never together', async () => {
    const one = gate();
    const events: string[] = [];
    let oneCalls = 0;
    let twoCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'WRITE-ONE')) {
        oneCalls += 1;
        if (oneCalls === 1) {
          events.push('one start');
          await one.wait;
          return turn({ toolCalls: [{ id: 'w1', name: 'create_files', input: { files: [{ path: 'shared.ts', content: 'export const one = 1;\n' }] } }] });
        }
        events.push('one end');
        return finish('one done');
      }
      if (marked(messages, 'WRITE-TWO')) {
        twoCalls += 1;
        if (twoCalls === 1) {
          events.push('two start');
          return read('shared.ts');
        }
        return turn({ toolCalls: [{ id: 'w2', name: 'edit_file', input: { edits: [{ path: 'shared.ts', search: 'one = 1', replace: 'one = 2', reason: 'test' }] } }] });
      }
      throw new Error('unexpected model call');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'implementer', task: 'WRITE-ONE', ownedFiles: ['shared.ts'], background: true });
    await runner.spawn({ role: 'implementer', task: 'WRITE-TWO', ownedFiles: ['shared.ts'], background: true });
    await until(() => events.includes('one start'));
    expect(events).toEqual(['one start']);
    one.open();
    await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(events).toEqual(['one start', 'one end', 'two start']);
    expect(await readFile(path.join(tmpDir, 'shared.ts'), 'utf8')).toContain('one = 2');
  });
});

describe('background helpers: messages, delivery and the completion gate', () => {
  it('delivers a message to the helper at its next step', async () => {
    const first = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'MSG-H')) throw new Error('unexpected model call');
      if (JSON.stringify(messages).includes('use the cache')) return finish('H used the cache');
      await first.wait;
      return read('notes.txt');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'MSG-H look', background: true });
    expect(runner.message('h1', 'use the cache')).toMatchObject({ ok: true });
    first.open();
    const waited = await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    expect(waited.text).toContain('H used the cache');
  });

  it('refuses a message to a helper that has ended, and names the way to continue it', async () => {
    mockedTurn.mockResolvedValue(finish('done'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'FAST-M look', background: true });
    await runner.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    const refused = runner.message('h1', 'late note');
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('continue');
  });

  it('a user message does not stop a background helper', async () => {
    const hold = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'STEER-H')) throw new Error('unexpected model call');
      if (JSON.stringify(messages).includes('read x.txt')) return finish('H kept going');
      await hold.wait;
      return read('x.txt');
    });
    const parent = makeParent();
    const runner = runnerFor(parent);
    await runner.spawn({ role: 'explorer', task: 'STEER-H look', background: true });
    enqueueSteer(parent.runId, 'change direction', 'steer');
    hold.open();
    await until(() => runner.views()[0]?.state !== 'running');
    clearSteerQueue(parent.runId);
    expect(runner.views()[0]?.state).toBe('done');
    expect(runner.takeNotes()).toContain('H kept going');
  });

  it('a wait returns at once when the user sends a message, and the helper keeps working', async () => {
    mockedTurn.mockImplementation(NEVER);
    const parent = makeParent();
    const runner = runnerFor(parent);
    await runner.spawn({ role: 'explorer', task: 'STUCK-W look', background: true });
    enqueueSteer(parent.runId, 'a new message', 'steer');
    const waited = await runner.wait(['h1'], { mode: 'all', timeoutMs: 60_000 });
    clearSteerQueue(parent.runId);
    expect(waited.text).toContain('Still working');
    expect(runner.views()[0]?.state).toBe('running');
  });

  it('reports a helper once: at the next turn, not again', async () => {
    mockedTurn.mockResolvedValue(finish('report once'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'FAST-N look', background: true });
    await until(() => runner.views()[0]?.state !== 'running');
    expect(runner.takeNotes()).toContain('report once');
    expect(runner.takeNotes()).toBe('');
    expect(runner.completionBlock()).toBe('');
  });

  it('a completion attempt is refused while a helper works and gets its report in the refusal', async () => {
    const hold = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!marked(messages, 'GATE-K')) throw new Error('unexpected model call');
      await hold.wait;
      return finish('K finished');
    });
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'GATE-K look', background: true });
    expect(runner.completionBlock()).toContain('1 helper is still working');
    hold.open();
    await until(() => runner.views()[0]?.state !== 'running');
    expect(runner.completionBlock()).toContain('K finished');
    expect(runner.completionBlock()).toBe('');
  });

  it('the main loop cannot finish while a helper works: it waits, then finishes with the report read', async () => {
    const hold = gate();
    let mainCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      // A helper's first message holds its "Subtask:"; the main agent's messages never do.
      if (JSON.stringify(messages).includes('Subtask:')) {
        await hold.wait;
        return finish('helper report');
      }
      // The main agent's script: spawn, try to finish, wait, finish.
      mainCalls += 1;
      if (mainCalls === 1) return turn({ toolCalls: [{ id: 'make-1', name: 'create_files', input: { files: [{ path: 'main.txt', content: 'main work\n' }] } }] });
      if (mainCalls === 2) {
        return turn({ toolCalls: [{ id: 'spawn-1', name: 'spawn_subagent', input: { role: 'explorer', task: 'HELPER-SLOW look', background: true } }] });
      }
      if (mainCalls === 3) return turn({ toolCalls: [{ id: 'finish-1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Too early.' } }] });
      if (mainCalls === 4) {
        hold.open();
        return turn({ toolCalls: [{ id: 'wait-1', name: 'wait_subagents', input: { ids: ['h1'], timeout_seconds: 5 } }] });
      }
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'finish-2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done with the helper report.' } }] });
    });
    const parent = makeParent();
    const runner = runnerFor(parent);
    const loop = new CodeAgentLoop();
    loop.seed('System.', 'MAIN-TASK: do the work with a helper.');
    const result = await loop.run(parent, { session: SESSION, budget: new ToolBudget(40, 60), evidenceGate: false });
    expect(result.stopReason).toBe('completed');
    expect(result.success).toBe(true);
    const seen = JSON.stringify(mockedTurn.mock.calls.map((call) => call[1]));
    expect(seen).toContain('Cannot finish while helpers work');
    expect(seen).toContain('helper=\\"h1\\"');
    expect(runner.views()[0]?.state).toBe('done');
  });
});

describe('background helpers: restart and the tools', () => {
  it('a restart reads the earlier helpers: it says which were cut off and never reuses their ids', async () => {
    mockedTurn.mockResolvedValue(finish('new one'));
    const earlier = [
      { type: 'subagent.started', payload: { helperId: 'h4', role: 'explorer', task: 'old look', background: true, callId: 'call-9' }, createdAt: 1 },
      { type: 'subagent.started', payload: { helperId: 'h2', role: 'explorer', task: 'older look', background: true }, createdAt: 2 },
      { type: 'subagent.completed', payload: { helperId: 'h2', role: 'explorer', success: true, state: 'done', summary: 'older report' }, createdAt: 3 },
    ];
    const runner = runnerFor(makeParent(), { loadEvents: async () => earlier });
    await runner.ready();
    const views = runner.views();
    expect(views.find((view) => view.id === 'h4')).toMatchObject({ state: 'cut_off' });
    expect(views.find((view) => view.id === 'h2')).toMatchObject({ state: 'done' });
    expect(runner.report('h2')).toBe('older report');

    const again = await runner.spawn({ role: 'explorer', task: 'retry look', background: true, callId: 'call-9' });
    expect(again.helperId).toBe('h4');
    expect(again.summary).toContain('was not started again');
    expect(mockedTurn).not.toHaveBeenCalled();

    const fresh = await runner.spawn({ role: 'explorer', task: 'FAST-P look', background: true });
    expect(fresh.helperId).toBe('h5');
  });

  it('spawn_subagent with background returns the id at once, and wait with timeout 0 reports where helpers are', async () => {
    mockedTurn.mockImplementation(NEVER);
    const parent = makeParent();
    const runner = runnerFor(parent);
    const host = {} as ToolHost;
    const started = await spawnSubagentTool(host, { id: 'c1', name: 'spawn_subagent', input: { role: 'explorer', task: 'STUCK-Q look', background: true, timeout_seconds: 5 } }, parent);
    expect(started.isError).toBeFalsy();
    expect(started.content).toContain('Started in the background as h1');
    expect(started.content).not.toContain('<subagent_output');
    expect(runner.views()[0]?.timeoutSeconds).toBe(30);

    const status = await waitSubagentsTool(host, { id: 'c2', name: 'wait_subagents', input: { timeout_seconds: 0 } }, parent);
    expect(status.content).toContain('h1 (explorer)');
    expect(status.content).toContain('Still working');
  });
});
