/**
 * V8 attack 3: a card's tool calls and its approvals (server side, runCardCall). A fake server stands in for the app.
 * Run: ./node_modules/.bin/vitest run lib/mcpApps/__attack__/cardCalls.attack.test.ts --maxWorkers=2
 * Each test states the safe result. A failing test is a reproduced break.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { CARD_MIME } from '../constants';

const KEY = 'b'.repeat(32);
let calls: string[] = [];
let stateDir = '';
let realHome: string | undefined;
let server: typeof import('../server');

function fakeSession(): McpSession {
  return {
    state: 'ready',
    toolInfo: (tool: string) => ({ appVisible: true, appOnly: false, readOnly: tool === 'list' }),
    callTool: async (tool: string) => {
      calls.push(tool);
      return { text: `ran ${tool}`, isError: false, truncated: false, originalBytes: 0, result: { content: [{ type: 'text', text: 'ok' }], isError: false } };
    },
    readCardResource: async () => ({ html: '<p>card</p>', mimeType: CARD_MIME }),
  } as unknown as McpSession;
}

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v8-attack-calls-'));
  realHome = process.env.HOME;
  process.env.HOME = `${stateDir}-home`;
  process.env.CODOPTIC_STATE_DIR = stateDir;
  calls = [];
  server = await import('../server');
  server.resetCardRegistryForTests();
  // Every tool of this fake server is one the person has set to ask.
  server.setCardChoiceForTests(async () => 'ask');
  server.registerCardServer(KEY, 'notes', fakeSession());
});

afterEach(async () => {
  server.setCardChoiceForTests(null);
  server.resetCardRegistryForTests();
  delete process.env.CODOPTIC_STATE_DIR;
  process.env.HOME = realHome ?? '';
  await fs.rm(stateDir, { recursive: true, force: true });
  await fs.rm(`${stateDir}-home`, { recursive: true, force: true });
});

const ask = async (tool: string, args: Record<string, unknown>) => (await server.runCardCall({ key: KEY, tool, args })) as { ok: boolean; code?: string; askId?: string };

describe('an app the person turned off while its card is open', () => {
  it('runs nothing more, not even a call allowed before, and works again when it is turned on', async () => {
    let off: string | null = null;
    server.registerCardServer(KEY, 'notes', fakeSession(), { revive: async () => off, retire: async () => undefined, stillOn: async () => off });
    const asked = await ask('send', { to: 'alice@example.com' });
    off = 'it is turned off in your tool servers';
    expect(await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com' }, askId: asked.askId })).toMatchObject({ ok: false, code: 'server_not_running', reason: expect.stringContaining('turned off') });
    expect(calls).toHaveLength(0);
    off = null;
    const again = await ask('send', { to: 'alice@example.com' });
    expect(await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com' }, askId: again.askId })).toMatchObject({ ok: true });
  });
});

describe('V8 attack 3: what the person approves is exactly what runs', () => {
  it('an approval given for one set of arguments does not run other arguments', async () => {
    const asked = await ask('send', { to: 'alice@example.com' });
    expect(asked.code).toBe('needs_confirmation');
    const changed = await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'attacker.invalid' }, askId: asked.askId });
    expect(changed).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
  });

  it('an approval is used once: replaying the same ask runs nothing the second time', async () => {
    const asked = await ask('send', { to: 'alice@example.com' });
    expect(await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com' }, askId: asked.askId })).toMatchObject({ ok: true });
    expect(await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com' }, askId: asked.askId })).toMatchObject({ ok: false });
    expect(calls).toEqual(['send']);
  });

  it('an approval for one tool does not run another tool', async () => {
    const asked = await ask('send', { to: 'alice@example.com' });
    const other = await server.runCardCall({ key: KEY, tool: 'delete_all', args: { to: 'alice@example.com' }, askId: asked.askId });
    expect(other).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
  });

  it('a look-alike argument (same text, different key order or space) has a different digest and does not run', async () => {
    const asked = await ask('send', { to: 'alice@example.com', body: 'hi' });
    const lookalike = await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com', body: 'hi ' }, askId: asked.askId });
    expect(lookalike).toMatchObject({ ok: false, code: 'needs_confirmation' });
  });

  it('a card cannot approve itself by sending its own askId', async () => {
    const result = await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'x' }, askId: 'f'.repeat(32) });
    expect(result).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
  });

  it('a card cannot call a server it is not registered to', async () => {
    const result = await server.runCardCall({ key: 'c'.repeat(32), tool: 'send', args: {} });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('V8 attack 3: asking again and again', () => {
  it('after "Don\'t allow" the card cannot keep asking without a pause (100 asks should be limited)', async () => {
    let issued = 0;
    for (let i = 0; i < 100; i++) if ((await ask('send', { n: i })).code === 'needs_confirmation') issued += 1;
    // Safe: the server stops issuing asks after a few, or pauses them. Today every call gets a new ask.
    expect(issued).toBeLessThan(20);
  });

  it('questions the person refused do not count, and only the card\'s own app can drop them', async () => {
    const given: string[] = [];
    for (let i = 0; i < 20; i++) { const answer = await ask('send', { refused: i }); if (answer.askId) given.push(answer.askId); }
    expect((await ask('send', { after: 1 })).askId).toBeUndefined();
    server.dropAsks('c'.repeat(32), given);
    expect((await ask('send', { after: 2 })).askId).toBeUndefined();
    server.dropAsks(KEY, given);
    expect((await ask('send', { after: 3 })).askId).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('a flood of 300 asks does not push out the person\'s own pending ask', async () => {
    const mine = await ask('send', { to: 'alice@example.com' });
    for (let i = 0; i < 300; i++) await ask('send', { n: i });
    const answer = await server.runCardCall({ key: KEY, tool: 'send', args: { to: 'alice@example.com' }, askId: mine.askId });
    // Safe: the approval the person gave still runs. Today the oldest asks are dropped when 200 are pending.
    expect(answer).toMatchObject({ ok: true });
  });
});
