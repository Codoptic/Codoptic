import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { serverCatalogue, type McpDeps, type McpLike } from '../connectors/mcp';
import { turnServerTools } from '../service';
import { appendEntry, newId } from '../store';

const stdio = (name: string): McpServerSpec => ({ transport: 'stdio', name, scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 }) as McpServerSpec;
const many = (prefix: string, count: number): DiscoveredTool[] => Array.from({ length: count }, (_, i) => ({ name: `${prefix}_${i}`, description: `Tool ${i}.`, inputSchema: { type: 'object', properties: {} } }));

/** Two stand-in servers: filesystem with 250 tools and other with 200, all accepted by the person. */
function fakeDeps(): McpDeps {
  const servers: Record<string, DiscoveredTool[]> = { filesystem: many('f', 250), other: many('o', 200) };
  const pinned = Object.fromEntries(Object.entries(servers).map(([name, list]) => [name, Object.fromEntries(list.map((item) => [item.name, pinOf(item)]))]));
  return {
    servers: [stdio('filesystem'), stdio('other')],
    approvedRoots: async () => ['/work/a'],
    isApproved: async () => true,
    pinsOf: async (_root, name) => pinned[name],
    open: (spec) => ({
      start: async () => undefined,
      listTools: async () => ({ tools: servers[spec.name] ?? [], rejected: [] }),
      callTool: async (): Promise<CallOutcome> => ({ text: 'ok', isError: false, truncated: false, originalBytes: 0 }),
      close: async () => undefined,
    }) as McpLike,
  };
}

const summaryOf = (tools: { spec: { name: string; description: string } }[]): string => tools.find((item) => item.spec.name === 'find_server_tools')?.spec.description ?? '';
const names = (tools: { spec: { name: string } }[]): string[] => tools.map((item) => item.spec.name);

describe('the tools a turn is offered, cut from the whole list through the Tic service', () => {
  let home: string;
  const previous = process.env.CODOPTIC_STATE_DIR;
  beforeAll(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'tic-turn-'));
    process.env.CODOPTIC_STATE_DIR = home;
  });
  afterAll(async () => {
    process.env.CODOPTIC_STATE_DIR = previous;
    await rm(home, { recursive: true, force: true });
  });

  it('a cut tool is offered in the turn that names it, and the summary is right for that turn', async () => {
    const ticId = newId('tic');
    const source = { catalogue: serverCatalogue(fakeDeps()), apps: Promise.resolve([]) };
    const plain = await turnServerTools(ticId, 'Please list the report files', source);
    expect(names(plain)).not.toContain('mcp__other__o_199');
    expect(summaryOf(plain)).toContain('other offers 150 of 200; 50 not offered.');
    expect(summaryOf(plain)).toContain('Only 400 tools in all are kept; 50 more are not offered.');

    const named = await turnServerTools(ticId, 'Use o_199 for this one', source);
    expect(names(named)).toContain('mcp__other__o_199');
    expect(summaryOf(named)).toContain('other offers 150 of 200; 50 not offered.');
    expect(summaryOf(named)).not.toContain('filesystem offers');
  });

  it('a tool this Tic used before is offered in a later turn, even when the message names nothing', async () => {
    const ticId = newId('tic');
    await appendEntry(ticId, { role: 'tool', text: 'ok', toolName: 'mcp__other__o_150' });
    const source = { catalogue: serverCatalogue(fakeDeps()), apps: Promise.resolve([]) };
    const later = await turnServerTools(ticId, 'Anything new today?', source);
    expect(names(later)).toContain('mcp__other__o_150');
    expect(names(later)).not.toContain('mcp__other__o_151');
    expect(summaryOf(later)).toContain('other offers 150 of 200; 50 not offered.');
  });

  it('every turn starts from the whole list: the cut of one turn does not change the next', async () => {
    const ticId = newId('tic');
    const source = { catalogue: serverCatalogue(fakeDeps()), apps: Promise.resolve([]) };
    await turnServerTools(ticId, 'Use o_199', source);
    const next = await turnServerTools(ticId, 'Hello', source);
    expect(names(next)).not.toContain('mcp__other__o_199');
    expect(summaryOf(next)).toContain('other offers 150 of 200; 50 not offered.');
  });

  it('a server that is also a connected app is offered once per tool, so its tools are not dropped as duplicates', async () => {
    // The Plugins page lists a server the person added as a connected app too, with the same tool names. Both sources must not both
    // reach the model: the model would see the name twice and Tic would drop it (loop.ts drops repeated names).
    const ticId = newId('tic');
    const app = { spec: { name: 'mcp__other__o_5', description: 'App copy.', inputSchema: { type: 'object', properties: {} } }, describe: () => ({ kind: 'send', once: false, target: 'other/o_5', preview: 'Ask.' }), run: async () => ({ text: 'ok' }) };
    const source = { catalogue: serverCatalogue(fakeDeps()), apps: Promise.resolve([app as never]) };
    const tools = await turnServerTools(ticId, 'Use o_5 for this one', source);
    expect(names(tools).filter((name) => name === 'mcp__other__o_5')).toHaveLength(1);
  });
});
