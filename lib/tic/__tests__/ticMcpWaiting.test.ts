// Round six review, point 4 (Tic). A running server call shows, under its running step, which server it waits for and the time so far.
// The words are cleared when the call ends.

import { describe, expect, it, vi } from 'vitest';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { endTurn, liveOf, startTurn, stepStart } from '../live';
import { mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import type { TicTool, ToolContext } from '../tool';

const ctx: ToolContext = { ticId: 'wait-1', via: 'mac' };
const tool: DiscoveredTool = { name: 'search', description: 'Searches.', inputSchema: { type: 'object', properties: {} } };
const spec = { transport: 'stdio', name: 'alpha', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as McpServerSpec;

function depsWith(open: McpDeps['open']): McpDeps {
  return { servers: [spec], approvedRoots: async () => ['/work/a'], isApproved: async () => true, pinsOf: async () => ({ search: pinOf(tool) }), open };
}

describe('a running server call says what it waits for', () => {
  it('shows the server name and the time so far under the step, and clears it when the call ends', async () => {
    vi.useFakeTimers();
    try {
      let release!: (outcome: CallOutcome) => void;
      const waiting = new Promise<CallOutcome>((resolve) => (release = resolve));
      const open = (): McpLike => ({
        start: async () => undefined,
        listTools: async () => ({ tools: [tool], rejected: [] }),
        callTool: () => waiting,
        close: async () => undefined,
      });
      const list = await mcpTools(depsWith(open));
      const search = list.find((item: TicTool) => item.spec.name === 'mcp__alpha__search')!;
      const turn = startTurn('wait-1', 'mac');
      stepStart('wait-1', 'c1', 'mcp__alpha__search');
      const running = search.run({ query: 'a' }, ctx);

      await vi.advanceTimersByTimeAsync(20_000);
      expect(liveOf('wait-1')?.steps[0]?.note).toBe('Waiting for alpha · 20 s so far');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(liveOf('wait-1')?.steps[0]?.note).toBe('Waiting for alpha · 40 s so far');

      release({ text: 'done', isError: false, truncated: false, originalBytes: 0 });
      await running;
      expect(liveOf('wait-1')?.steps[0]?.note).toBeUndefined();
      endTurn('wait-1', turn, 'done');
    } finally {
      vi.useRealTimers();
    }
  });
});
