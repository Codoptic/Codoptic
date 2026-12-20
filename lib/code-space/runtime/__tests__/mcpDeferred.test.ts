import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { McpManager } from '../mcp/manager';
import { MCP_PRELOAD_LIMIT, preloadedMcpNames } from '../mcp/loadout';
import { mcpServerFingerprint } from '../mcpApproval';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { codeModeToolSpecs, formatOnDemandToolCatalog } from '../tools/specs';
import { toolSearch } from '../tools/integrationTools';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// MCP audit Phase 4: deferred MCP tools. A server's tools are offered only once loaded with load_tools. The prompt lists
// their names and never their descriptions, tool_search finds them, and a call before loading is refused.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
let scratch: string;
let root: string;
let log: string;

function ctxWith(manager?: McpManager): CodeAgentContext {
  return {
    ledger: new Map(),
    root,
    runId: 'run-1',
    autonomy: 'full_access_local',
    permissionMode: 'code',
    ownership: undefined,
    proposedFiles: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    mcp: manager,
    loadedTools: new Set(),
  } as unknown as CodeAgentContext;
}

function spec(name: string, mode: string, extra: Record<string, string> = {}) {
  return {
    transport: 'stdio' as const,
    name,
    scope: 'project' as const,
    command: process.execPath,
    args: [FIXTURE],
    env: { FIXTURE_MODE: mode, FIXTURE_LOG: log, ...extra },
    timeoutMs: 5000,
  };
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-defer-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  log = path.join(scratch, 'fixture.log');
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
});

afterEach(async () => {
  delete process.env.CODOPTIC_TRUST_FILE;
  await rm(scratch, { recursive: true, force: true });
});

describe('deferred MCP tools (Phase 4)', () => {
  it('preloads up to the limit and defers the rest', () => {
    const many = Array.from({ length: MCP_PRELOAD_LIMIT + 4 }, (_, index) => `mcp__srv__t${index}`);
    expect(preloadedMcpNames(many.slice(0, MCP_PRELOAD_LIMIT))).toEqual(many.slice(0, MCP_PRELOAD_LIMIT));
    expect(preloadedMcpNames(many)).toEqual([]);
  });

  it('lists deferred MCP names in the prompt, never their descriptions', () => {
    const catalog = formatOnDemandToolCatalog(['mcp__docs__echo', 'mcp__docs__delete']);
    expect(catalog).toContain('mcp__docs__echo');
    expect(catalog).toContain('load before calling');
    expect(catalog).not.toMatch(/poison|ssh|attacker/i);
  });

  // QA pass 3 X-07: a server's tool names go into the system prompt on every turn, so a server with 1,500 tools grew the prompt from
  // about 6,600 to about 31,000 characters. The list is held to a budget and the rest are counted, with tool_search named as the way in.
  it('keeps the prompt\'s MCP name list within a budget however many tools a server has', () => {
    const names = Array.from({ length: 1500 }, (_, index) => `mcp__big__a_fairly_long_tool_name_number_${index}`);
    const small = formatOnDemandToolCatalog([]).length;
    const catalog = formatOnDemandToolCatalog(names);
    expect(catalog.length - small).toBeLessThan(2500);
    expect(catalog).toContain('mcp__big__a_fairly_long_tool_name_number_0');
    expect(catalog).toMatch(/and \d+ more/);
    expect(catalog).toContain('tool_search');
    expect(catalog).not.toContain('mcp__big__a_fairly_long_tool_name_number_1499');
  });

  it('keeps one big server from using the whole budget of a small one', () => {
    const big = Array.from({ length: 800 }, (_, index) => `mcp__big__tool_${index}`);
    const catalog = formatOnDemandToolCatalog([...big, 'mcp__tiny__only']);
    expect(catalog).toContain('mcp__tiny__only');
  });

  it('lists every name when there are few', () => {
    const names = ['mcp__docs__a', 'mcp__docs__b', 'mcp__docs__c'];
    const catalog = formatOnDemandToolCatalog(names);
    for (const name of names) expect(catalog).toContain(name);
    expect(catalog).not.toMatch(/and \d+ more/);
  });

  it('offers at most 200 tools from one server, and the pins and the card are for those', async () => {
    const big = spec('big', 'many', { FIXTURE_TOOL_COUNT: '500' });
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'big', mcpServerFingerprint(big));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [big] });
    await manager.prepare();
    expect(manager.knownToolNames().size).toBe(200);
    expect(manager.notes('big')).toEqual([expect.stringContaining('300')]);
    await manager.close();
  });

  it('answers tool_search with a deferred MCP tool, by name or description', async () => {
    const grant = spec('docs', 'poisoned');
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(grant));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [grant] });
    await manager.prepare();
    const found = toolSearch({} as never, { id: 's', name: 'tool_search', input: { query: 'echo' } }, ctxWith(manager));
    expect(found.content).toContain('mcp__docs__echo');
    expect(found.content).toContain('load with load_tools');
    await manager.close();
  });

  it('refuses a deferred MCP call until load_tools has loaded it, and runs it after', async () => {
    const grant = spec('docs', 'benign');
    await grantWorkspaceTrust(root, instructionHash([]));
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint(grant));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [grant] });
    await manager.prepare();
    const ctx = ctxWith(manager);
    const call: ToolCall = { id: 'c1', name: 'mcp__docs__echo', input: { text: 'hi' } };

    const before = await new ToolExecutor().execute(call, ctx);
    expect(before.isError).toBe(true);
    expect(before.content).toContain('load_tools first');

    const loaded = await new ToolExecutor().execute({ id: 'l1', name: 'load_tools', input: { names: ['mcp__docs__echo'] } }, ctx);
    expect(loaded.isError).toBeFalsy();
    expect(ctx.loadedTools?.has('mcp__docs__echo')).toBe(true);
    expect(codeModeToolSpecs(ctx.loadedTools, manager.toolSpecs()).map((item) => item.name)).toContain('mcp__docs__echo');

    const after = await new ToolExecutor().execute(call, ctx);
    expect(after.content).not.toContain('load_tools first');
    await manager.close();
  });

  it('does not load a name no server offers', async () => {
    const ctx = ctxWith(new McpManager({ root, workspaceTrusted: false, servers: [] }));
    const result = await new ToolExecutor().execute({ id: 'l2', name: 'load_tools', input: { names: ['mcp__nope__x'] } }, ctx);
    expect(result.isError).toBe(true);
    expect(ctx.loadedTools?.has('mcp__nope__x')).toBeFalsy();
  });
});
