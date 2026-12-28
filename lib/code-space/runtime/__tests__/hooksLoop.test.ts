import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { loadUserHooks } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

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

// Parity build, hooks: PostToolUse talks back after a call, and Stop sends an unfinished run back to work.

const mockedTurn = vi.mocked(chatTurnWithTools);
let tmpDir: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-loop-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-loop-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  mockedTurn.mockReset();
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const done = (id: string, summary = 'Finished.') => turn({ stopReason: 'end_turn', toolCalls: [{ id, name: 'attempt_completion', input: { success: false, summary } }] });

async function context(hooks: unknown, runtime: Array<[string, unknown]>): Promise<CodeAgentContext> {
  await mkdir(path.join(tmpDir, '.agent'), { recursive: true });
  await writeFile(path.join(tmpDir, '.agent', 'hooks.json'), JSON.stringify({ hooks }));
  const first = await loadUserHooks(tmpDir);
  await grantHookTrust(tmpDir, first.pinned!.digest);
  return {
    root: tmpDir, runId: 'run-h', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: (_event: AgentSSEEvent) => {},
    emitRuntime: async (type: string, payload: unknown) => void runtime.push([type, payload]),
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    userHooks: await loadUserHooks(tmpDir),
  } as unknown as CodeAgentContext;
}

const run = async (ctx: CodeAgentContext) => {
  const loop = new CodeAgentLoop();
  loop.seed('system', 'task');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
  return { result, loop };
};

describe('PostToolUse in the loop', () => {
  it('adds the hook message to the tool result the model reads, and records it', async () => {
    await writeFile(path.join(tmpDir, 'a.txt'), 'hello\n');
    const runtime: Array<[string, unknown]> = [];
    const ctx = await context({ PostToolUse: [{ matcher: 'read_file', command: 'echo "remember the style guide" >&2; exit 2' }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'a.txt' } }] }))
      .mockResolvedValueOnce(done('t2'));
    const { loop } = await run(ctx);
    const toolMessage = loop.messages.find((m) => m.role === 'tool' && m.toolResults?.some((r) => r.toolCallId === 't1'));
    const content = toolMessage?.toolResults?.find((r) => r.toolCallId === 't1')?.content ?? '';
    expect(content).toContain('hello');
    expect(content).toContain('[PostToolUse hook] remember the style guide');
    expect(toolMessage?.toolResults?.find((r) => r.toolCallId === 't1')?.isError).toBeFalsy();
    expect(runtime.some(([type]) => type === 'hook.feedback')).toBe(true);
  });

  it('does not run for a call a PreToolUse hook blocked', async () => {
    const runtime: Array<[string, unknown]> = [];
    const marker = path.join(tmpDir, 'post-ran');
    const ctx = await context({ PreToolUse: [{ command: 'exit 2' }], PostToolUse: [{ command: `touch ${marker}` }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'a.txt' } }] }))
      .mockResolvedValueOnce(done('t2'));
    await run(ctx);
    await expect(import('node:fs/promises').then((fs) => fs.stat(marker))).rejects.toThrow();
  });
});

describe('PostToolUseFailure in the loop', () => {
  it('adds the hook message after a call that ran and failed, and records it', async () => {
    const runtime: Array<[string, unknown]> = [];
    const ctx = await context({ PostToolUseFailure: [{ matcher: 'read_file', command: 'echo "the file is missing" >&2; exit 2' }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'missing.txt' } }] }))
      .mockResolvedValueOnce(done('t2'));
    const { loop } = await run(ctx);
    const toolMessage = loop.messages.find((m) => m.role === 'tool' && m.toolResults?.some((r) => r.toolCallId === 't1'));
    const content = toolMessage?.toolResults?.find((r) => r.toolCallId === 't1')?.content ?? '';
    expect(toolMessage?.toolResults?.find((r) => r.toolCallId === 't1')?.isError).toBe(true);
    expect(content).toContain('[PostToolUseFailure hook] the file is missing');
    expect(runtime.some(([type, payload]) => type === 'hook.feedback' && (payload as { event?: string }).event === 'PostToolUseFailure')).toBe(true);
  });

  it('does not run after a call that succeeded', async () => {
    await writeFile(path.join(tmpDir, 'a.txt'), 'hello\n');
    const runtime: Array<[string, unknown]> = [];
    const marker = path.join(tmpDir, 'fail-ran');
    const ctx = await context({ PostToolUseFailure: [{ command: `touch ${marker}` }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'a.txt' } }] }))
      .mockResolvedValueOnce(done('t2'));
    await run(ctx);
    await expect(import('node:fs/promises').then((fs) => fs.stat(marker))).rejects.toThrow();
  });
});

describe('Stop in the loop', () => {
  it('sends the run back to work with the reason, then lets it finish once the hook is satisfied', async () => {
    const runtime: Array<[string, unknown]> = [];
    const flag = path.join(tmpDir, 'ok');
    // Blocks until a file exists, so the second attempt (after the model "fixes" it) passes.
    const ctx = await context({ Stop: [{ command: `test -f ${flag} || { echo "create the ok file first" >&2; exit 2; }` }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(done('t1', 'Done early.'))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'create_files', input: { files: [{ path: 'ok', content: 'x' }] } }] }))
      .mockResolvedValueOnce(done('t3', 'Done for real.'));
    const { result, loop } = await run(ctx);
    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Done for real.');
    const first = loop.messages.find((m) => m.role === 'tool' && m.toolResults?.some((r) => r.toolCallId === 't1'));
    const rejected = first?.toolResults?.find((r) => r.toolCallId === 't1');
    expect(rejected?.isError).toBe(true);
    expect(rejected?.content).toContain('create the ok file first');
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(1);
  });

  it('stops blocking after three tries so a hook cannot hold a run forever', async () => {
    const runtime: Array<[string, unknown]> = [];
    const ctx = await context({ Stop: [{ command: 'echo "never satisfied" >&2; exit 2' }] }, runtime);
    for (let i = 1; i <= 5; i += 1) mockedTurn.mockResolvedValueOnce(done(`t${i}`));
    const { result } = await run(ctx);
    expect(result.completed).toBe(true);
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(3);
    expect(runtime.some(([type]) => type === 'hook.stop_limit')).toBe(true);
  });

  it('also runs when the model ends its turn with text and no completion call (QA C-5)', async () => {
    const runtime: Array<[string, unknown]> = [];
    const flag = path.join(tmpDir, 'ok2');
    const ctx = await context({ Stop: [{ command: `test -f ${flag} || { echo "create the ok2 file first" >&2; exit 2; }` }] }, runtime);
    mockedTurn
      .mockResolvedValueOnce(turn({ text: 'All done, nothing more to do.', stopReason: 'end_turn' }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'create_files', input: { files: [{ path: 'ok2', content: 'x' }] } }] }))
      .mockResolvedValueOnce(turn({ text: 'Now it is really done.', stopReason: 'end_turn' }));
    const { result, loop } = await run(ctx);
    expect(result.summary).toBe('Now it is really done.');
    expect(result.stopReason).toBe('provider_end');
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(1);
    const sentBack = loop.messages.find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('create the ok2 file first'));
    expect(sentBack).toBeTruthy();
  });

  it('counts the blocks for the run, not for one loop instance, so a second loop on the same run cannot start the cap again (QA C-6)', async () => {
    const runtime: Array<[string, unknown]> = [];
    const ctx = await context({ Stop: [{ command: 'echo "never satisfied" >&2; exit 2' }] }, runtime);
    for (let i = 1; i <= 8; i += 1) mockedTurn.mockResolvedValueOnce(done(`t${i}`));
    await run(ctx);
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(3);
    // The validation phase runs a second loop on the same context.
    await run(ctx);
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(3);
  });

  it('does not run in a helper agent, whose finish is not the run finishing', async () => {
    const runtime: Array<[string, unknown]> = [];
    const ctx = await context({ Stop: [{ command: 'exit 2' }] }, runtime);
    (ctx as { isSubagent?: boolean }).isSubagent = true;
    mockedTurn.mockResolvedValueOnce(done('t1'));
    const { result } = await run(ctx);
    expect(result.completed).toBe(true);
    expect(runtime.some(([type]) => type === 'hook.stop_blocked')).toBe(false);
  });
});

describe('SubagentStop in the loop', () => {
  it('sends a helper back to work with the reason, then lets it finish; the cap and the event name are the helper\'s own', async () => {
    const runtime: Array<[string, unknown]> = [];
    const flag = path.join(tmpDir, 'helper-ok');
    const ctx = await context({ SubagentStop: [{ command: `test -f ${flag} || { echo "write the helper-ok file first" >&2; exit 2; }` }] }, runtime);
    (ctx as { isSubagent?: boolean }).isSubagent = true;
    mockedTurn
      .mockResolvedValueOnce(done('t1', 'Helper done early.'))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'create_files', input: { files: [{ path: 'helper-ok', content: 'x' }] } }] }))
      .mockResolvedValueOnce(done('t3', 'Helper done for real.'));
    const { result } = await run(ctx);
    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Helper done for real.');
    const blocked = runtime.filter(([type]) => type === 'hook.stop_blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]?.[1]).toMatchObject({ event: 'SubagentStop' });
  });

  it('is not run for the main run, which has its own Stop event, and stops blocking after three tries', async () => {
    const runtime: Array<[string, unknown]> = [];
    const mainRun = await context({ SubagentStop: [{ command: 'exit 2' }] }, runtime);
    mockedTurn.mockResolvedValueOnce(done('m1'));
    expect((await run(mainRun)).result.completed).toBe(true);
    expect(runtime.some(([type]) => type === 'hook.stop_blocked')).toBe(false);

    const helper = await context({ SubagentStop: [{ command: 'echo "never satisfied" >&2; exit 2' }] }, runtime);
    (helper as { isSubagent?: boolean }).isSubagent = true;
    for (let i = 1; i <= 5; i += 1) mockedTurn.mockResolvedValueOnce(done(`h${i}`));
    expect((await run(helper)).result.completed).toBe(true);
    expect(runtime.filter(([type]) => type === 'hook.stop_blocked')).toHaveLength(3);
  });
});

