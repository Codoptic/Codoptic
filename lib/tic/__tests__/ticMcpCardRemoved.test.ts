/** A card kept by a real call from the person's own server goes when the Tic that made the call is removed (mcp.ts keeps it for that Tic). */
import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { loadCardHtml } from '@/lib/mcpApps/store';
import { CARD_MIME } from '@/lib/mcpApps/constants';
import { mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import { firstTic, removeTic, saveTic } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

const CARD_URI = 'ui://lab-chart/view.html';
const HTML = '<p>chart kept for the second Tic</p>';
const spec = { transport: 'stdio', name: 'lab-chart', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as unknown as McpServerSpec;
const tools: DiscoveredTool[] = [{ name: 'show_chart', description: 'Shows a chart.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }];

/** A server whose show_chart declares a view, as a real session reports it. */
function fake(): McpLike {
  return {
    start: async () => undefined,
    listTools: async () => ({ tools, rejected: [] }),
    callTool: async (): Promise<CallOutcome> => ({
      text: 'Chart of 3 values.', isError: false, truncated: false, originalBytes: 18, card: CARD_URI,
      result: { content: [{ type: 'text', text: 'Chart of 3 values.' }], isError: false, structuredContent: { values: [1, 2, 3] } },
    }) as CallOutcome,
    close: async () => undefined,
    readCardResource: async (uri: string) => {
      if (uri !== CARD_URI) throw new Error('unknown view');
      return { html: HTML, mimeType: CARD_MIME };
    },
  } as McpLike;
}

function deps(): McpDeps {
  const pinned = Object.fromEntries(tools.map((item) => [item.name, pinOf(item)]));
  return { servers: [spec], approvedRoots: async () => ['/work/a'], isApproved: async () => true, pinsOf: async () => pinned, open: () => fake() };
}

describe('a card a Tic keeps through a real server call', () => {
  it('is gone once that Tic is removed, and the other Tic keeps nothing of it', async () => {
    await firstTic();
    const second = await saveTic({ name: 'Second', colour: 'blue', about: '' });
    const show = (await mcpTools(deps())).find((tool) => tool.spec.name === 'mcp__lab-chart__show_chart');
    expect(show).toBeDefined();

    const outcome = await show!.run({}, { ticId: second.id, via: 'mac' });
    const hash = outcome.appView?.keep?.htmlHash;
    expect(hash).toBeTruthy();
    expect(await loadCardHtml(hash!)).not.toBeNull();

    await removeTic(second.id);
    expect(await loadCardHtml(hash!)).toBeNull();
  });
});
