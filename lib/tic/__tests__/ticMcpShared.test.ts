import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import type { TicTool, ToolContext } from '../tool';

// Round six review, point 2. Tic keeps one session per server. A session must stay open while any call on it is still running, and a
// failed session must not be closed under a call that is still running. Starting a session that is already up must do no harm.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const ctx: ToolContext = { ticId: 'test', via: 'mac' };
const tool: DiscoveredTool = { name: 'search', description: 'Searches.', inputSchema: { type: 'object', properties: {} } };
const spec = { transport: 'stdio', name: 'alpha', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as McpServerSpec;

const byName = (list: TicTool[], name: string): TicTool => {
  const found = list.find((item) => item.spec.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

/** A fake session whose calls the test decides: a call can wait for the test, or fail. `closed` counts closes. */
function controlled(calls: Array<(name: string) => Promise<CallOutcome>>) {
  const state = { opened: 0, calls: 0, closed: [] as number[] };
  const open = (): McpLike => {
    const index = state.opened;
    state.opened += 1;
    return {
      start: async () => undefined,
      listTools: async () => ({ tools: [tool], rejected: [] }),
      callTool: async (name) => {
        // The calls are numbered across the sessions, so a new session does not repeat the first call.
        const step = calls[state.calls] ?? calls[calls.length - 1]!;
        state.calls += 1;
        return step(name);
      },
      close: async () => {
        state.closed.push(index);
      },
    };
  };
  return { state, open };
}

function depsWith(open: McpDeps['open']): McpDeps {
  return { servers: [spec], approvedRoots: async () => ['/work/a'], isApproved: async () => true, pinsOf: async () => ({ search: pinOf(tool) }), open };
}

describe('one shared session per server', () => {
  it('a failed call does not close the session under a call still running; new calls get a new session', async () => {
    let release!: (outcome: CallOutcome) => void;
    const waiting = new Promise<CallOutcome>((resolve) => {
      release = resolve;
    });
    const fake = controlled([
      () => waiting, // the first call: still running when the second one fails
      async () => {
        throw new Error('connection reset');
      },
      async () => ({ text: 'fine', isError: false, truncated: false, originalBytes: 0 }),
    ]);
    const list = await mcpTools(depsWith(fake.open));
    const search = byName(list, 'mcp__alpha__search');
    const first = search.run({ query: 'a' }, ctx);
    const second = await search.run({ query: 'b' }, ctx);
    expect(second.failed).toBe(true);
    // The failed session is out of the pool, but the running call still has it: nothing is closed yet.
    expect(fake.state.closed).toEqual([]);
    const third = await search.run({ query: 'c' }, ctx);
    expect(third.text).toBe('fine');
    expect(fake.state.opened).toBe(2);
    release({ text: 'late', isError: false, truncated: false, originalBytes: 0 });
    await first;
    // The last call on the failed session has ended, so it is closed now.
    expect(fake.state.closed).toEqual([0]);
  });
});

describe('starting a session that is already up', () => {
  it('a second start() with a real session does no harm: same process, and the next call still works', async () => {
    const session = new McpSession({ transport: 'stdio', name: 'fx', scope: 'project', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'benign' }, timeoutMs: 30_000 });
    await session.start();
    const pid = session.pid;
    await session.start();
    expect(session.pid).toBe(pid);
    expect(session.state).toBe('ready');
    await expect(session.callTool('ping', {})).resolves.toMatchObject({ text: 'pong' });
    await session.close();
  });
});
