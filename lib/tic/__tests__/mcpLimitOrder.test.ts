import { screenQuestions } from '../serverQuestions';
import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { mcpTools, MCP_TOOL_LIMIT, namedIn, orderForLimit, type Built, type McpDeps, type McpLike } from '../connectors/mcp';
import type { TicTool, ToolContext } from '../tool';

const stdio = (name: string): McpServerSpec => ({ transport: 'stdio', name, scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 }) as McpServerSpec;
const tool = (name: string): DiscoveredTool => ({ name, description: `Does ${name}.`, inputSchema: { type: 'object', properties: {} } });
const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const many = (prefix: string, count: number): DiscoveredTool[] => Array.from({ length: count }, (_, i) => tool(`${prefix}_${i}`));

/** Fake servers: each has its tools, all accepted by the person. `calls` keeps what each tool was asked. */
function depsFor(servers: Record<string, DiscoveredTool[]>, extra: Partial<McpDeps> = {}, session?: (name: string) => Partial<McpLike>): McpDeps {
  const pinned = Object.fromEntries(Object.entries(servers).map(([name, list]) => [name, Object.fromEntries(list.map((item) => [item.name, pinOf(item)]))]));
  return {
    servers: Object.keys(servers).map(stdio),
    approvedRoots: async () => ['/work/a'],
    isApproved: async () => true,
    pinsOf: async (_root, name) => pinned[name],
    open: (spec) => {
      const base: McpLike = {
        start: async () => undefined,
        listTools: async () => ({ tools: servers[spec.name] ?? [], rejected: [] }),
        callTool: async (): Promise<CallOutcome> => ({ text: 'ok', isError: false, truncated: false, originalBytes: 0 }),
        close: async () => undefined,
      };
      return { ...base, ...(session?.(spec.name) ?? {}) };
    },
    ...extra,
  };
}

const findSummary = (list: TicTool[]): string => list.find((item) => item.spec.name === 'find_server_tools')?.spec.description ?? '';

describe('naming a tool or a server in the message', () => {
  const cases: Array<[string, boolean]> = [
    ['Please run mcp__alpha__list_files for me', true],
    ['Use the list_files tool on the folder', true],
    ['Can you search the web for this?', false],
    ['List my files and search for the report', false],
    ['I want to get the latest numbers', false],
    ['Check the alpha server for errors', true],
    ['The alphabet is long', false],
    ['Show me the alpha-beta results', false],
    ['What does the grid look like?', false],
    ['Sort the items by date, please', false],
    ['Could you make a new note about the trip?', false],
    ['The list_files output looks odd', true],
  ];
  it.each(cases)('%s → %s', (message, expected) => {
    expect(namedIn(message, 'alpha', 'list_files', 'mcp__alpha__list_files')).toBe(expected);
  });
  it('a single common word never names a tool with no underscore or hyphen', () => {
    expect(namedIn('please search and find it', 'zeta', 'search', 'mcp__zeta__search')).toBe(false);
  });
});

describe('which tools a full list keeps first', () => {
  const entry = (server: string, bare: string): Built => ({ item: { spec: { name: `mcp__${server}__${bare}`, description: '', inputSchema: {} }, describe: () => ({ kind: 'reach', once: true, target: '', preview: '' }), run: async () => ({ text: '' }) } as unknown as TicTool, server, bare });
  it('puts tools used before first, then named ones, then the rest, keeping each order', () => {
    const list = [entry('a', 'get_x'), entry('b', 'get_y'), entry('c', 'get_z')];
    const order = orderForLimit(list, { used: new Set(['mcp__c__get_z']), message: 'run get_y now' });
    expect(order.map((item) => item.item.spec.name)).toEqual(['mcp__c__get_z', 'mcp__b__get_y', 'mcp__a__get_x']);
  });
  it('keeps the server order when there is no hint', () => {
    const list = [entry('a', 'get_x'), entry('b', 'get_y')];
    expect(orderForLimit(list, undefined).map((item) => item.server)).toEqual(['a', 'b']);
  });
});

describe('mcpTools over the limit', () => {
  it('names each server that lost tools, with what it offers of its total', async () => {
    const list = await mcpTools(depsFor({ filesystem: many('f', 250), other: many('o', 200) }));
    expect(findSummary(list)).toContain('other offers 150 of 200; 50 not offered.');
    expect(findSummary(list)).not.toContain('filesystem offers');
    expect(findSummary(list)).toContain(`Only ${MCP_TOOL_LIMIT} tools in all are kept; 50 more are not offered.`);
  });
  it('keeps the tools the person used before, and those named in the message, when the list is over the limit', async () => {
    const list = await mcpTools(depsFor({ filesystem: many('f', 250), other: many('o', 200) }, { limit: { message: 'Use the other server, o_199 please', used: new Set(['mcp__filesystem__f_249']) } }));
    const names = list.map((item) => item.spec.name);
    expect(names).toContain('mcp__other__o_199');
    expect(names).toContain('mcp__filesystem__f_249');
    expect(names.filter((name) => name.startsWith('mcp__other__'))).toHaveLength(200);
    // Naming the server "other" brings all of its 200 tools first, so the loss falls on filesystem.
    expect(findSummary(list)).toContain('filesystem offers 200 of 250; 50 not offered.');
    expect(findSummary(list)).not.toContain('other offers');
  });
  it('says nothing about servers when the list fits', async () => {
    const list = await mcpTools(depsFor({ small: many('s', 5) }));
    expect(findSummary(list)).not.toContain('not offered');
  });
});

describe('a server question during a call', () => {
  const askingSession = (ask: { password?: boolean }) => () => ({
    callTool: async (_name: string, _args: Record<string, unknown>, options?: { onQuestion?: (r: { message: string; requestedSchema: unknown }) => Promise<{ action: string }> }): Promise<CallOutcome> => {
      const schema = ask.password ? { type: 'object', properties: { password: { type: 'string' } }, required: ['password'] } : { type: 'object', properties: { city: { type: 'string', title: 'City' } } };
      const answer = await options?.onQuestion?.({ message: 'Which one?', requestedSchema: schema });
      return { text: `server got ${answer?.action ?? 'nothing'}`, isError: false, truncated: false, originalBytes: 0 };
    },
  });

  it('refuses a password or key question and names the refusal in the result', async () => {
    const list = await mcpTools(depsFor({ vault: [tool('get_item')] }, {}, askingSession({ password: true })));
    const result = await list.find((item) => item.spec.name === 'mcp__vault__get_item')!.run({}, ctx);
    expect(result.text).toContain('server got decline');
    expect(result.text).toContain('asked for a password, token or key in a form. That is refused');
  });
  it('a plain question from a run with no chat waits on the Tic screen, and ends with the call', async () => {
    const list = await mcpTools(depsFor({ maps: [tool('route')] }, {}, askingSession({})));
    const controller = new AbortController();
    const running = list.find((item) => item.spec.name === 'mcp__maps__route')!.run({}, { ...ctx, signal: controller.signal });
    for (let i = 0; i < 200 && screenQuestions(ctx.ticId).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(screenQuestions(ctx.ticId).map((item) => item.server)).toEqual(['maps']);
    controller.abort();
    const result = await running;
    expect(result.text).toContain('ended before it was answered');
  });
});
