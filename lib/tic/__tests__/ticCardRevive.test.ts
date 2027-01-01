import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { saveRules } from '@/lib/code-space/runtime/permissionRules';
import { registerCardServer, resetCardRegistryForTests, runCardCall, setCardChoiceForTests } from '@/lib/mcpApps/server';
import { cardHooksByKey, mcpTools, type McpDeps, type McpLike } from '../connectors/mcp';
import type { ToolContext } from '../tool';

/** A card's button pressed long after Tic's reply: Tic closes a server a minute after its last use, and a restart forgets it. */
const spec = { transport: 'stdio', name: 'lab-form', scope: 'user', command: 'node', args: ['form.js'], env: {}, timeoutMs: 30_000 } as unknown as McpServerSpec;
const tool = { name: 'save', description: 'Saves.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
const ctx: ToolContext = { ticId: 'revive', via: 'mac' };
let opened = 0;
let closed = 0;
let slow: Promise<void> | null = null;
let called = 0;

function fake(): McpLike {
  opened += 1;
  const session = {
    state: 'new',
    start: async () => void (session.state = 'ready'),
    listTools: async () => ({ tools: [tool], rejected: [] }),
    toolInfo: () => ({ appVisible: true, readOnly: true }),
    callTool: async () => {
      called += 1;
      await slow;
      if (session.state !== 'ready') throw new Error('closed in the middle');
      return { text: 'Saved.', isError: false, truncated: false, originalBytes: 6, card: 'ui://lab-form/view.html' };
    },
    readCardResource: async () => ({ html: '<p>form</p>', mimeType: 'text/html;profile=mcp-app' }),
    close: async () => { closed += 1; session.state = 'closed'; },
  };
  return session as unknown as McpLike;
}

describe('a button on a Tic card, pressed later', () => {
  let dir = '';
  const before = process.env.CODOPTIC_STATE_DIR;
  let servers: McpServerSpec[];
  let approved = true;
  let deps: McpDeps;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tic-revive-'));
    process.env.CODOPTIC_STATE_DIR = dir;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    resetCardRegistryForTests();
    setCardChoiceForTests(async () => 'allow');
    opened = closed = called = 0;
    slow = null;
    servers = [spec];
    approved = true;
    deps = { get servers() { return servers; }, approvedRoots: async () => [dir], isApproved: async () => approved, pinsOf: async () => ({ save: pinOf(tool as never) }), open: () => fake() };
  });
  afterEach(async () => {
    vi.useRealTimers();
    setCardChoiceForTests(null);
    resetCardRegistryForTests();
    if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = before;
    await rm(dir, { recursive: true, force: true });
  });
  const cardKey = async (): Promise<string> => {
    const item = (await mcpTools(deps)).find((found) => found.spec.name === 'mcp__lab-form__save')!;
    return (await item.run({}, ctx)).appView!.keep!.key!;
  };
  const idle = () => vi.advanceTimersByTimeAsync(61_000);

  it('starts the closed server again and runs, and the server closes again by itself', async () => {
    const key = await cardKey();
    await idle();
    expect(closed).toBe(1);
    expect(await runCardCall({ key, tool: 'save', args: {} })).toMatchObject({ ok: true, text: 'Saved.' });
    expect(opened).toBe(2);
    await idle();
    expect(closed).toBe(2);
  });

  it('is found again by its key after a restart, when nothing is registered', async () => {
    const key = await cardKey();
    await idle();
    resetCardRegistryForTests();
    const hooks = (await cardHooksByKey(key, deps))!;
    expect(await hooks.revive()).toBeNull();
    expect(await runCardCall({ key, tool: 'save', args: {} })).toMatchObject({ ok: true });
    expect(await cardHooksByKey('0'.repeat(32), deps)).toBeUndefined();
  });

  it('keeps the server open while a slow call of the card runs', async () => {
    const key = await cardKey();
    let finish = () => undefined as void;
    slow = new Promise<void>((resolve) => { finish = resolve; });
    const call = runCardCall({ key, tool: 'save', args: {} });
    // The call that made the card was the first.
    await vi.waitFor(() => expect(called).toBe(2));
    await vi.advanceTimersByTimeAsync(180_000);
    finish();
    expect(await call).toMatchObject({ ok: true });
  });

  it('says why when the server is turned off, changed or no longer approved, and starts nothing', async () => {
    const key = await cardKey();
    await idle();
    const press = async () => (await runCardCall({ key, tool: 'save', args: {} })) as { code?: string; reason?: string };
    servers = [{ ...spec, disabled: true } as McpServerSpec];
    expect(await press()).toMatchObject({ code: 'server_not_running', reason: 'The app is not running: it is turned off in your tool servers.' });
    servers = [{ ...spec, args: ['other.js'] } as McpServerSpec];
    expect((await press()).reason).toContain('its set-up changed');
    servers = [];
    expect((await press()).reason).toContain('no longer in your tool servers');
    servers = [spec];
    approved = false;
    expect((await press()).reason).toContain('no longer approved');
    expect(opened).toBe(1);
  });

  it('obeys a deny rule of the project that approved the server', async () => {
    const key = await cardKey();
    await saveRules(dir, { allow: [], ask: [], deny: ['mcp__lab-form__save'] });
    expect(await runCardCall({ key, tool: 'save', args: {} })).toMatchObject({ ok: false, code: 'refused' });
  });

  it('a card nobody knows says what to do, once', async () => {
    registerCardServer('f'.repeat(32), 'gone', { state: 'closed' } as never);
    const answer = (await runCardCall({ key: 'f'.repeat(32), tool: 'save', args: {} })) as { reason: string };
    expect(answer.reason).toContain('send the request again');
    expect(answer.reason).not.toMatch(/not running.*not running/);
  });
});
