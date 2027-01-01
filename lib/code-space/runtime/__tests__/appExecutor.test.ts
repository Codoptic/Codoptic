import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { AppRun } from '../mcp/appRun';
import type { AppToolRule } from '../mcp/appGate';

// The MCP branch of the executor with the Plugins page's answer: fakes for the servers, nothing contacts a real app.

afterEach(() => vi.restoreAllMocks());

const NAME = 'mcp__neon__list_slow_queries';
const DELETE = 'mcp__neon__drop_project';

function fakeMcp(startFailures: Array<{ server: string; reason: string; code: string }> = []) {
  const invoke = vi.fn(async () => ({ text: 'rows: 3', isError: false }));
  return {
    invoke,
    mcp: {
      knownToolNames: () => new Set([NAME, DELETE, 'mcp__docs__search']),
      toolSpecs: () => [
        { name: NAME, description: 'Lists the slowest queries', inputSchema: { type: 'object', properties: {} } },
        { name: DELETE, description: 'Deletes a project', inputSchema: { type: 'object', properties: {} } },
        { name: 'mcp__docs__search', description: 'Searches the docs', inputSchema: { type: 'object', properties: {} } },
      ],
      startFailures: () => startFailures,
      unavailableNotices: () => [],
      invoke,
    },
  };
}

function ctxWith(opts: { autonomy?: CodeAgentContext['autonomy']; rules?: AppToolRule[]; mcp?: unknown; events?: AgentSSEEvent[]; apps?: string[] } = {}): CodeAgentContext {
  const rules = new Map((opts.rules ?? []).map((rule) => [`mcp__${rule.server}__${rule.tool}`, rule] as const));
  const mcp = (opts.mcp ?? fakeMcp().mcp) as { startFailures: () => Array<{ server: string; code: string }> };
  // The same rule the run uses: a server whose failure is a sign-in that ended.
  const signedOut = () => new Set(mcp.startFailures().filter((failure) => failure.code === 'mcp_sign_in_required').map((failure) => failure.server));
  const appRun = opts.rules || opts.apps ? new AppRun(rules, [], signedOut, new Set(opts.apps ?? ['neon'])) : undefined;
  return {
    root: process.cwd(),
    runId: 'run-app',
    projectId: 'proj-app',
    sessionId: 'sess-app',
    autonomy: opts.autonomy ?? 'approval_required',
    emit: (event: AgentSSEEvent) => void opts.events?.push(event),
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    mcp: mcp as never,
    appRun,
    loadedTools: new Set([NAME, DELETE, 'mcp__docs__search']),
  } as CodeAgentContext;
}

const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({ id: `c-${name}`, name, input });
const allowRule: AppToolRule = { server: 'neon', tool: 'list_slow_queries', agentOn: true, answer: { permission: 'allow', alwaysAsks: false, kind: 'read', known: true } };
const deleteRule: AppToolRule = { server: 'neon', tool: 'drop_project', agentOn: true, answer: { permission: 'allow', alwaysAsks: true, kind: 'delete', known: true } };
const blockRule: AppToolRule = { server: 'neon', tool: 'drop_project', agentOn: true, answer: { permission: 'block', alwaysAsks: true, kind: 'delete', known: true } };

describe('an allowed app tool runs without asking', () => {
  it('runs it and never parks it', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval');
    const { invoke, mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call(NAME), ctxWith({ rules: [allowRule], mcp }));
    expect(park).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeFalsy();
  });
});

describe('an always-asks tool asks every time', () => {
  it('parks with everyTime, so no remembered rule lifts it and no always-allow is offered', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval').mockResolvedValue({ content: 'parked', isError: true, recoverable: true });
    const { invoke, mcp } = fakeMcp();
    await new ToolExecutor().execute(call(DELETE), ctxWith({ rules: [deleteRule], mcp }));
    expect(park).toHaveBeenCalledWith(expect.anything(), expect.anything(), DELETE, expect.any(String), { everyTime: true });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('a blocked tool is refused before any approval', () => {
  it('does not park it and does not run it', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval');
    const { invoke, mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call(DELETE), ctxWith({ rules: [blockRule], mcp }));
    expect(park).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content).toContain('blocked on the Plugins page');
  });
});

describe('a project server keeps today\'s rule', () => {
  it('asks as it did before: the parked approval has no everyTime flag', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval').mockResolvedValue({ content: 'parked', isError: true, recoverable: true });
    const { mcp } = fakeMcp();
    await new ToolExecutor().execute(call('mcp__docs__search'), ctxWith({ rules: [allowRule], mcp }));
    expect(park).toHaveBeenCalledTimes(1);
    expect(park.mock.calls[0]?.[4]).toBeUndefined();
  });
});

describe('a tool that changes an app, when the run does not change things by itself', () => {
  const writeRule: AppToolRule = { ...allowRule, tool: 'drop_project', answer: { permission: 'allow', alwaysAsks: false, kind: 'write', known: true } };

  it('is refused in plan mode, with no card', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval');
    const { invoke, mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call(DELETE), { ...ctxWith({ autonomy: 'suggest_only', rules: [writeRule], mcp }), permissionMode: 'plan' });
    expect(result.isError).toBe(true);
    expect(park).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('asks first in a Code run that reviews each change', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval').mockResolvedValue({ content: 'waiting for you', isError: true });
    const { invoke, mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call(DELETE), ctxWith({ autonomy: 'suggest_only', rules: [writeRule], mcp }));
    expect(park).toHaveBeenCalledTimes(1);
    expect(result.content).toBe('waiting for you');
    expect(invoke).not.toHaveBeenCalled();
    park.mockRestore();
  });
});

describe('a server that is not on the Plugins page, in a run that reviews each change', () => {
  it('asks first in a Code run, and stays refused in Plan, in Ask and for a helper', async () => {
    const park = vi.spyOn(ToolExecutor.prototype, 'parkApproval').mockResolvedValue({ content: 'waiting for you', isError: true });
    const { invoke, mcp } = fakeMcp();
    const base = ctxWith({ autonomy: 'suggest_only', mcp });
    expect((await new ToolExecutor().execute(call('mcp__docs__search'), base)).content).toBe('waiting for you');
    for (const other of [{ permissionMode: 'plan' as const }, { permissionMode: 'ask' as const }, { isSubagent: true }]) {
      const refused = await new ToolExecutor().execute(call('mcp__docs__search'), { ...base, ...other });
      expect(refused, JSON.stringify(other)).toMatchObject({ isError: true, content: expect.stringMatching(/blocked|read-only|not available|only read/i) });
    }
    expect(park).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    park.mockRestore();
  });
});

describe('an expired sign-in', () => {
  it('gives one line, one Sign in again button, and no retry', async () => {
    const events: AgentSSEEvent[] = [];
    const failures: Array<{ server: string; reason: string; code: string }> = [];
    const { invoke, mcp } = fakeMcp(failures);
    // The first call finds the sign-in ended: the manager then lists the server as needing sign-in.
    invoke.mockImplementationOnce(async () => {
      failures.push({ server: 'neon', reason: 'needs sign-in', code: 'mcp_sign_in_required' });
      return { text: 'MCP server "neon" needs sign-in.', isError: true, code: 'mcp_sign_in_required' } as never;
    });
    const ctx = ctxWith({ rules: [allowRule], mcp, events });
    const first = await new ToolExecutor().execute(call(NAME), ctx);
    expect(first.content.split('\n')).toHaveLength(1);
    expect(first.content).toContain('Do not retry');
    const second = await new ToolExecutor().execute(call(NAME), ctx);
    expect(second.content).toContain('Do not retry');
    // The second call is refused by the gate before the server is asked again.
    expect(invoke).toHaveBeenCalledTimes(1);
    const cards = events.filter((event) => event.type === 'agent_status');
    expect(cards.length).toBeGreaterThan(0);
  });
});

describe('a helper never gets a wider rule than its own autonomy', () => {
  it('refuses a write app tool for a helper at suggest_only, even when the app allows it', async () => {
    const writeRule: AppToolRule = { ...allowRule, tool: 'drop_project', answer: { permission: 'allow', alwaysAsks: false, kind: 'write', known: true } };
    const result = await new ToolExecutor().execute(call(DELETE), { ...ctxWith({ autonomy: 'suggest_only', rules: [writeRule] }), isSubagent: true });
    expect(result.refused).toBe('mode');
  });
});

describe('tool_search finds the tool a plain request means, and never lists a blocked one', () => {
  it('finds the slow-query tool for "slow queries in neon"', async () => {
    const { mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call('tool_search', { query: 'slow queries in neon' }), ctxWith({ rules: [allowRule], mcp }));
    expect(result.content).toContain(NAME);
    expect(result.content).not.toContain('mcp__docs__search');
  });

  it('does not list a tool the Plugins page blocks', async () => {
    const { mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call('tool_search', { query: 'drop project' }), ctxWith({ rules: [blockRule], mcp }));
    expect(result.content).not.toContain(DELETE);
  });
});

describe('suggest_app asks for a Connect card and connects nothing', () => {
  it('returns the reply, emits one card with a button to the Plugins page, and runs nothing', async () => {
    const events: AgentSSEEvent[] = [];
    const { invoke, mcp } = fakeMcp();
    const result = await new ToolExecutor().execute(call('suggest_app', { need: 'slow queries in postgres' }), ctxWith({ rules: [allowRule], mcp, events }));
    expect(result.content).toContain('/plugins?app=');
    expect(result.content).toContain('goes on without it');
    const cards = events.filter((event) => event.type === 'agent_status');
    expect(cards.length).toBeGreaterThan(0);
    expect(invoke).not.toHaveBeenCalled();
  });
});
