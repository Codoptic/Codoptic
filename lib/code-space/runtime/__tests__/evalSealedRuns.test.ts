import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { withWritesHeld } from '../evalHold';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// E1 point 1: run_script and run_validation_matrix in a comparison run are sealed the way run_command is. With the Mac sandbox
// they run in the copy with no network; without it they are held and the one sandbox sentence is returned. The sandbox switch is
// faked here, so the test does not depend on the machine it runs on.

const sandbox = vi.hoisted(() => ({ on: false }));
vi.mock('../sandboxRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sandboxRuntime')>()),
  readOnlyShellAvailable: () => sandbox.on,
}));

let dir: string;

function ctxWith(root: string, terminal: TerminalRunner, runScript?: CodeAgentContext['runScript']): CodeAgentContext {
  return {
    root,
    runId: 'run-sealed',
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
    terminal,
    autonomy: 'full_access_local',
    permissionMode: 'code',
    mcp: { knownToolNames: () => new Set(), toolSpecs: () => [], readsOnly: () => false, unavailableNotices: () => [], invoke: vi.fn() },
    loadedTools: new Set(),
    runScript,
  } as unknown as CodeAgentContext;
}

function fakeTerminal() {
  const run = vi.fn(async (_command: unknown, _root: unknown, _signal?: unknown, _options?: { offline?: boolean }) => ({ status: 'passed', command: 'python3 validate.py', exitCode: 0, output: 'all checks passed', durationMs: 1 }));
  return { terminal: { run } as unknown as TerminalRunner, run };
}

let previousSandbox: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'eval-sealed-'));
  previousSandbox = process.env.CODE_SPACE_SANDBOX;
  process.env.CODE_SPACE_SANDBOX = 'off';
});
afterEach(() => {
  sandbox.on = false;
  vi.clearAllMocks();
  rmSync(dir, { recursive: true, force: true });
  if (previousSandbox === undefined) delete process.env.CODE_SPACE_SANDBOX;
  else process.env.CODE_SPACE_SANDBOX = previousSandbox;
});

describe('E1 point 1: validation matrix in a comparison run', () => {
  it('runs with the sandbox and no network when the sandbox is there', async () => {
    sandbox.on = true;
    const { terminal, run } = fakeTerminal();
    const result = await withWritesHeld(() => new ToolExecutor().execute({ id: 'v1', name: 'run_validation_matrix', input: {} }, ctxWith(dir, terminal)));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[3]).toMatchObject({ offline: true });
    expect(result.content).not.toMatch(/recorded that this would run/);
  });

  it('is held with the one sandbox sentence, and nothing runs, when there is no sandbox', async () => {
    sandbox.on = false;
    const { terminal, run } = fakeTerminal();
    const result = await withWritesHeld(() => new ToolExecutor().execute({ id: 'v2', name: 'run_validation_matrix', input: {} }, ctxWith(dir, terminal)));
    expect(run).not.toHaveBeenCalled();
    expect(result.content).toMatch(/^Test run: commands are held/);
  });

  it('outside a comparison it runs as before, with the network allowed', async () => {
    sandbox.on = true;
    const { terminal, run } = fakeTerminal();
    await new ToolExecutor().execute({ id: 'v3', name: 'run_validation_matrix', input: {} }, ctxWith(dir, terminal));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[3]?.offline).toBeFalsy();
  });
});

describe('E1 point 1: run_script in a comparison run', () => {
  it('passes the gate with the sandbox, and its own tool calls still go through the gate', async () => {
    sandbox.on = true;
    const runScript = vi.fn(async () => ({ content: 'script ran' }));
    const { terminal } = fakeTerminal();
    const result = await withWritesHeld(() => new ToolExecutor().execute({ id: 's1', name: 'run_script', input: { code: 'return 1' } }, ctxWith(dir, terminal, runScript)));
    expect(runScript).toHaveBeenCalledTimes(1);
    expect(result.content).toBe('script ran');
  });

  it('is held with the one sandbox sentence when there is no sandbox', async () => {
    sandbox.on = false;
    const runScript = vi.fn(async () => ({ content: 'script ran' }));
    const { terminal } = fakeTerminal();
    const result = await withWritesHeld(() => new ToolExecutor().execute({ id: 's2', name: 'run_script', input: { code: 'return 1' } }, ctxWith(dir, terminal, runScript)));
    expect(runScript).not.toHaveBeenCalled();
    expect(result.content).toMatch(/^Test run: commands are held/);
  });
});
