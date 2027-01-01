import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import type { TicTool, ToolContext } from '../tool';
import { readView, resetCardRegistryForTests } from '@/lib/mcpApps/server';
import { CARD_MIME } from '@/lib/mcpApps/constants';

/**
 * A server that declares an app view on one tool. Its call returns the view's pointer and the whole answer, as a real session does.
 * The card's page is read through the session, so the fake reads it too.
 */
const CARD_URI = 'ui://lab-chart/view.html';
const HTML = '<p>chart</p>';
const spec = { transport: 'stdio', name: 'lab-chart', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as unknown as McpServerSpec;
const tools: DiscoveredTool[] = [
  { name: 'show_chart', description: 'Shows a chart.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'add', description: 'Adds.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
];

function fake(): McpLike & { state: string; readCardResource: (uri: string) => Promise<{ html: string; mimeType: string }> } {
  return {
    state: 'ready',
    start: async () => undefined,
    listTools: async () => ({ tools, rejected: [] }),
    callTool: async (name: string): Promise<CallOutcome> => {
      if (name !== 'show_chart') return { text: 'Added.', isError: false, truncated: false, originalBytes: 6 };
      return {
        text: 'Chart of 3 values.',
        isError: false,
        truncated: false,
        originalBytes: 18,
        card: CARD_URI,
        result: { content: [{ type: 'text', text: 'Chart of 3 values.' }], isError: false, structuredContent: { values: [1, 2, 3] } },
      } as CallOutcome;
    },
    close: async () => undefined,
    readCardResource: async (uri: string) => {
      if (uri !== CARD_URI) throw new Error('unknown view');
      return { html: HTML, mimeType: CARD_MIME };
    },
  };
}

function deps(stateDir: string): McpDeps {
  void stateDir;
  const pinned = Object.fromEntries(tools.map((item) => [item.name, pinOf(item)]));
  return {
    servers: [spec],
    approvedRoots: async () => ['/work/a'],
    isApproved: async () => true,
    pinsOf: async () => pinned,
    open: () => fake(),
  };
}

const ctx: ToolContext = { ticId: 'test-card', via: 'mac' };

describe('a Tic tool result with an app view', () => {
  let stateDir = '';
  const before = process.env.CODOPTIC_STATE_DIR;
  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-cards-'));
    process.env.CODOPTIC_STATE_DIR = stateDir;
    resetCardRegistryForTests();
  });
  afterEach(async () => {
    if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = before;
    resetCardRegistryForTests();
    await rm(stateDir, { recursive: true, force: true });
  });

  async function runTool(name: string): Promise<TicTool> {
    const list = await mcpTools(deps(stateDir));
    const found = list.find((item) => item.spec.name === `mcp__lab-chart__${name}`);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  }

  it('shows the view under the reply, with the kept page and the whole answer', async () => {
    const outcome = await (await runTool('show_chart')).run({}, ctx);
    expect(outcome.appView).toEqual({
      server: 'lab-chart',
      tool: 'show_chart',
      uri: CARD_URI,
      text: 'Chart of 3 values.',
      keep: expect.objectContaining({ key: expect.any(String), htmlHash: expect.any(String), resultId: expect.any(String) }),
    });
  });

  it('reads the view from the running server through its key', async () => {
    const outcome = await (await runTool('show_chart')).run({}, ctx);
    const key = outcome.appView?.keep?.key ?? '';
    // No kept page is passed: the view is read from the running server, found by its key.
    const answer = await readView({ key, uri: CARD_URI });
    expect(answer).toEqual(expect.objectContaining({ ok: true, html: HTML }));
  });

  it('adds no view to a result without one', async () => {
    const outcome = await (await runTool('add')).run({}, ctx);
    expect(outcome.appView).toBeUndefined();
    expect(outcome.text).toBe('Added.');
  });

  it('tells the model where the card can be seen: in Codoptic it is on screen, in a chat app it is not', async () => {
    const inApp = await (await runTool('show_chart')).run({}, ctx);
    expect(inApp.text).toMatch(/^Chart of 3 values\.\n\n\[Codoptic: the person sees this result as an interactive card/);
    const inWhatsApp = await (await runTool('show_chart')).run({}, { ...ctx, via: 'whatsapp' });
    expect(inWhatsApp.text).toMatch(/only Codoptic itself shows\. Give the person the answer in words/);
  });
});
