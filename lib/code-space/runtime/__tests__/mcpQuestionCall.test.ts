import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StdioServerSpec } from '../mcp/configFile';
import { McpSession } from '../mcp/session';

// A real server process asks a form question in the middle of a call. The person's time does not count against the server's limit,
// and overlapping calls each keep their own way of asking.
const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const LIMIT = 1_000;
let dir: string;
let session: McpSession;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-ask-'));
  const spec: StdioServerSpec = { name: 'fx', scope: 'user', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'ask' }, timeoutMs: LIMIT };
  session = new McpSession(spec, { cwd: dir });
  await session.start();
});
afterEach(async () => {
  await session.close();
  await rm(dir, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a question in the middle of a call', () => {
  it('waits longer than the server\'s own limit for the person, then carries on', async () => {
    const result = await session.callTool('echo', { text: 'a' }, { onQuestion: async (request) => {
      expect(request.message).toBe('Which folder for a?');
      await wait(LIMIT * 2.5);
      return { action: 'accept', content: { folder: 'docs' } };
    } });
    expect(result.text).toBe('a: {"action":"accept","content":{"folder":"docs"}}');
  });

  it('is still asked of the person after an overlapping call has ended, and never of a call that is over', async () => {
    const asked: string[] = [];
    let answerFirst!: () => void;
    const first = session.callTool('echo', { text: 'one' }, { onQuestion: async () => { asked.push('one'); await new Promise<void>((resolve) => { answerFirst = resolve; }); return { action: 'decline' }; } });
    await wait(100);
    const second = session.callTool('ping', {}, { onQuestion: async () => { asked.push('two'); return { action: 'decline' }; } });
    await second;
    const third = session.callTool('echo', { text: 'three' }, { onQuestion: async () => { asked.push('three'); return { action: 'decline' }; } });
    await third;
    answerFirst();
    expect((await first).text).toContain('"decline"');
    expect(asked).toEqual(['one', 'three']);
    // Nobody to ask: declined at once.
    expect((await session.callTool('echo', { text: 'four' })).text).toContain('"decline"');
    expect(asked).toHaveLength(2);
  });

  it('a server that does not answer at all still runs out of time', async () => {
    const quiet = new McpSession({ name: 'q', scope: 'user', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'slow-call' }, timeoutMs: 300 }, { cwd: dir });
    await quiet.start();
    await expect(quiet.callTool('echo', { text: 'x' }, { onQuestion: async () => ({ action: 'decline' }) })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    await quiet.close();
  });
});
