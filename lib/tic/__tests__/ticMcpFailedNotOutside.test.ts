/** A call that fails before any server words come back is Codoptic's own words: it does not make the chat read outside words. */
import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import { factsOf } from '../context';
import { useStateDir } from './adversary-harness';

useStateDir();

const spec = { transport: 'stdio', name: 'lab-chart', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as unknown as McpServerSpec;
const tools: DiscoveredTool[] = [{ name: 'show_chart', description: 'Shows a chart.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }];

function fake(): McpLike {
  return {
    start: async () => undefined,
    listTools: async () => ({ tools, rejected: [] }),
    callTool: async (): Promise<CallOutcome> => ({ text: 'never reached', isError: false, truncated: false, originalBytes: 0 }) as CallOutcome,
    close: async () => undefined,
  } as McpLike;
}

describe('a failed server call that read no server words', () => {
  it('is not marked as outside words, so the chat does not say it read outside words', async () => {
    const pinned = Object.fromEntries(tools.map((item) => [item.name, pinOf(item)]));
    // Approved when the tool is listed, then no longer approved when it runs: the call is refused before the server is asked anything.
    let asked = 0;
    const deps: McpDeps = { servers: [spec], approvedRoots: async () => ['/work/a'], isApproved: async () => (asked += 1) === 1, pinsOf: async () => pinned, open: () => fake() };
    const show = (await mcpTools(deps)).find((tool) => tool.spec.name === 'mcp__lab-chart__show_chart');
    expect(show).toBeDefined();
    const outcome = await show!.run({}, { ticId: 'tic-test', via: 'mac' });
    expect(outcome.failed).toBe(true);
    expect(factsOf([{ id: 'n', at: 1, role: 'tool', text: outcome.text, ...(outcome.untrusted ? { untrusted: true } : {}) } as never]).untrusted).toBe(false);
  });
});
