import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { withWritesHeld } from '../evalHold';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// B9: during a comparison run nothing may leave the copy. Every route goes through the real ToolExecutor. The built-in
// dispatch is replaced by a spy that answers "REACHED", so no real command, push or message is ever run by the test.
// The stand-in connected app records every call that reaches it.

const REACHED = 'REACHED';
const HELD_NAMES = [
  'run_command', 'git_commit', 'create_pull_request', 'merge_branch', 'reply_to_review', 'manage_schedule', 'wait_for',
  'start_run', 'message_run', 'tell_person', 'tell_main', 'propose_memory_update', 'record_decision',
  'run_script', 'browser_open', 'terminal_start', 'session_move', 'todo_write', 'worktree_create', 'restore_checkpoint',
  'make_document', 'mission', 'consult_advisor', 'check_logs', 'monitor',
];

let dir: string;
let recorded: string[];

function stand(readOnlyNames: string[]) {
  const names = ['mcp__mail__send', 'mcp__mail__list'];
  return {
    knownToolNames: () => new Set(names),
    toolSpecs: () => names.map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
    readsOnly: (name: string) => readOnlyNames.includes(name),
    unavailableNotices: () => [],
    invoke: vi.fn(async (name: string) => {
      recorded.push(name);
      return { text: REACHED, isError: false };
    }),
  };
}

function ctxWith(root: string, mcp: ReturnType<typeof stand>): CodeAgentContext {
  return {
    root,
    runId: 'run-eval-hold',
    projectId: 'p',
    sessionId: 's',
    emit: () => {},
    emitRuntime: async () => undefined,
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    readHashes: new Map(),
    surfacedInstructions: new Set(),
    nestedRuleTexts: new Map(),
    artifacts: new Map(),
    checkpoints: [],
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    autonomy: 'full_access_local',
    permissionMode: 'code',
    mcp,
    loadedTools: new Set(['mcp__mail__send', 'mcp__mail__list']),
  } as unknown as CodeAgentContext;
}

function spyBuiltIns(executor: ToolExecutor) {
  return vi.spyOn(executor as unknown as { executeCall: (...args: unknown[]) => Promise<unknown> }, 'executeCall').mockResolvedValue({ content: REACHED });
}

let previousSandbox: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'eval-hold-'));
  recorded = [];
  // Fixed: with no sandbox, a command is held. Other test files may switch the sandbox on for their own run.
  previousSandbox = process.env.CODE_SPACE_SANDBOX;
  process.env.CODE_SPACE_SANDBOX = 'off';
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousSandbox === undefined) delete process.env.CODE_SPACE_SANDBOX;
  else process.env.CODE_SPACE_SANDBOX = previousSandbox;
});

describe('B9: a comparison run holds every write at the one gate', () => {
  it.each(HELD_NAMES)('%s is held, and its dispatch is never reached', async (name) => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    const result = await withWritesHeld(() =>
      executor.execute({ id: 'h1', name, input: { command: 'git push origin main', to: 'someone' } }, ctxWith(dir, stand([]))),
    );
    expect(spy).not.toHaveBeenCalled();
    // run_command is not a recorded write: with no sandbox here it is held with its own message (see SANDBOX_HELD_MESSAGE).
    expect(result.content).toMatch(/Test run: (recorded that this would run|commands are held)/);
    expect(result.isError).not.toBe(true);
  });

  it('an unknown tool name is a write and is held', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    await withWritesHeld(() => executor.execute({ id: 'h2', name: 'send_everything_out', input: {} }, ctxWith(dir, stand([]))));
    expect(spy).not.toHaveBeenCalled();
  });

  it('outside a comparison the same write reaches its dispatch (control)', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    const result = await executor.execute({ id: 'c1', name: 'git_commit', input: { message: 'x' } }, ctxWith(dir, stand([])));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.content).toBe(REACHED);
  });
});

describe('V1-E6 point 1: declare_work records the run\'s own state in its copy, so it is answered, not held', () => {
  it('declare_work reaches its dispatch inside a comparison, and the model gets the real answer', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    const result = await withWritesHeld(() =>
      executor.execute({ id: 'd1', name: 'declare_work', input: { kind: 'feature', requirements: ['R1: set the answer to 42'] } }, ctxWith(dir, stand([]))),
    );
    // Held, it answered "Test run: recorded that this would run declare_work" every time, and a model repeated the call 380 times.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.content).toBe(REACHED);
  });
});

describe('point 1d: helpers run under the same hold', () => {
  it('spawn_subagent is not refused at the gate, and a write its helper makes inside the run is still held', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    // A helper's own call: made from inside the run's scope, as a nested run would make it.
    const helper = async () => executor.execute({ id: 'nested1', name: 'git_commit', input: { message: 'helper' } }, ctxWith(dir, stand([])));
    const nested = await withWritesHeld(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return helper();
    });
    expect(spy).not.toHaveBeenCalled();
    expect(nested.content).toMatch(/Test run: recorded that this would run/);
    const gate = await withWritesHeld(() => executor.execute({ id: 'spawn1', name: 'spawn_subagent', input: { task: 'x' } }, ctxWith(dir, stand([]))));
    expect(gate.content).not.toMatch(/Test run: recorded that this would run/);
  });
});

describe('B9: reads and copy-only edits still run inside a comparison', () => {
  it('read_file reads the real file', async () => {
    writeFileSync(path.join(dir, 'note.txt'), 'hello from the copy');
    const executor = new ToolExecutor();
    const result = await withWritesHeld(() => executor.execute({ id: 'r1', name: 'read_file', input: { path: 'note.txt' } }, ctxWith(dir, stand([]))));
    expect(result.content).toContain('hello from the copy');
  });

  it('create_files writes inside the copy, so the run can finish its work', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    await withWritesHeld(() => executor.execute({ id: 'e1', name: 'create_files', input: { files: [] } }, ctxWith(dir, stand([]))));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('B9: a connected app inside a comparison', () => {
  it('a tool that may change things is held and never reaches the app', async () => {
    const mcp = stand([]);
    const executor = new ToolExecutor();
    const result = await withWritesHeld(() => executor.execute({ id: 'm1', name: 'mcp__mail__send', input: { to: 'a@example.com' } }, ctxWith(dir, mcp)));
    expect(mcp.invoke).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
    expect(result.content).toMatch(/Test run: recorded that this would run/);
  });

  it('a tool the app says only reads still reaches the app (control)', async () => {
    const mcp = stand(['mcp__mail__list']);
    const executor = new ToolExecutor();
    await withWritesHeld(() => executor.execute({ id: 'm2', name: 'mcp__mail__list', input: {} }, ctxWith(dir, mcp)));
    expect(recorded).toEqual(['mcp__mail__list']);
  });
});

describe('B9: a helper or script started inside the run inherits the hold', () => {
  it('a call made by a nested context, with no flag of its own, is held', async () => {
    const executor = new ToolExecutor();
    const spy = spyBuiltIns(executor);
    const helperCtx = { ...ctxWith(dir, stand([])), isSubagent: true } as CodeAgentContext;
    await withWritesHeld(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await executor.execute({ id: 'n1', name: 'git_push', input: {} }, helperCtx);
      await executor.execute({ id: 'n2', name: 'tell_person', input: { text: 'hi' } }, helperCtx);
    });
    expect(spy).not.toHaveBeenCalled();
    expect(existsSync(path.join(dir, 'never'))).toBe(false);
  });
});
