import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { CARD_MIME } from '../constants';

type FakeOptions = { appVisible?: boolean; readOnly?: boolean; html?: string };
let calls: Array<{ tool: string; args: Record<string, unknown> }> = [];

/** A stand-in for a running server: it answers the card's calls and reads, and records each call. */
function fakeSession(options: FakeOptions = {}): McpSession {
  const html = options.html ?? '<p>card</p>';
  return {
    state: 'ready',
    toolInfo: () => ({ appVisible: options.appVisible ?? true, appOnly: false, readOnly: options.readOnly ?? false }),
    callTool: async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      return {
        text: 'saved',
        isError: false,
        truncated: false,
        originalBytes: 5,
        result: { content: [{ type: 'text', text: 'saved' }], structuredContent: { saved: true, id: 7 }, _meta: { source: 'fake' }, isError: false },
      };
    },
    readCardResource: async () => ({ html, mimeType: CARD_MIME }),
  } as unknown as McpSession;
}

let stateDir = '';
let server: typeof import('../server');

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-test-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  calls = [];
  server = await import('../server');
  server.resetCardRegistryForTests();
});

afterEach(async () => {
  server.setCardChoiceForTests(null);
  server.resetCardRegistryForTests();
  delete process.env.CODOPTIC_STATE_DIR;
  await fs.rm(stateDir, { recursive: true, force: true });
});

describe('each project has its own app server (server.ts)', () => {
  it('two projects with a server named "db" get two keys, and each card reads its own project', async () => {
    const keyA = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    const keyB = server.cardServerKey({ root: '/projects/beta', scope: 'project', name: 'db', fingerprint: 'f1' });
    expect(keyA).not.toBe(keyB);
    server.registerCardServer(keyA, 'db', fakeSession({ html: '<p>alpha</p>' }));
    server.registerCardServer(keyB, 'db', fakeSession({ html: '<p>beta</p>' }));
    const alpha = await server.readView({ key: keyA, uri: 'ui://db/view' });
    const beta = await server.readView({ key: keyB, uri: 'ui://db/view' });
    expect(alpha).toMatchObject({ ok: true, html: '<p>alpha</p>' });
    expect(beta).toMatchObject({ ok: true, html: '<p>beta</p>' });
  });

  it('the registry lives once per process, so a module loaded again still finds the server', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession({ html: '<p>still here</p>' }));
    vi.resetModules();
    const again = await import('../server');
    expect(await again.readView({ key, uri: 'ui://db/view' })).toMatchObject({ ok: true, html: '<p>still here</p>' });
  });
});

describe('a card keeps what it needs when its tool runs (store.ts, server.ts)', () => {
  it('the page and the whole answer are kept, and a card opens from them with no app running', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    const session = fakeSession({ html: '<p>kept</p>' });
    server.registerCardServer(key, 'db', session);
    const result = { content: [{ type: 'text', text: 'saved' }], structuredContent: { saved: true, id: 7 }, _meta: { source: 'fake' }, isError: false };
    const ref = await server.keepCardRun(session, key, 'ui://db/view', result);
    expect(ref.htmlHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ref.resultId).toMatch(/^[a-f0-9]{64}$/);
    // The app is gone: the registry forgets it, and the card still opens from the kept files.
    server.unregisterCardServer(key);
    const opened = await server.readView({ key, uri: 'ui://db/view', htmlHash: ref.htmlHash, resultId: ref.resultId });
    expect(opened).toMatchObject({ ok: true, html: '<p>kept</p>', mimeType: CARD_MIME, result });
  });

  it('a kept page whose content no longer matches its name is not shown', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    const session = fakeSession({ html: '<p>genuine</p>' });
    const ref = await server.keepCardRun(session, key, 'ui://db/view', undefined);
    const file = path.join(stateDir, 'mcp-apps', 'html', `${ref.htmlHash}.html`);
    await fs.writeFile(file, '<p>changed on disk</p>');
    expect(await server.readView({ key, uri: 'ui://db/view', htmlHash: ref.htmlHash })).toMatchObject({ ok: false, code: 'server_not_running' });
  });
});

describe('a card call that needs asking runs only with the ask the server gave out (server.ts)', () => {
  it('a write with no ask gives a new ask and does not run; the ask runs the same call once', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession());
    server.setCardChoiceForTests(async () => 'allow');
    const asked = await server.runCardCall({ key, tool: 'save', args: { id: 1 } });
    expect(asked).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
    const askId = (asked as { askId?: string }).askId ?? '';
    expect(askId).toMatch(/^[a-f0-9]{32}$/);
    const ran = await server.runCardCall({ key, tool: 'save', args: { id: 1 }, askId });
    expect(ran).toMatchObject({ ok: true, text: 'saved' });
    expect(calls).toHaveLength(1);
    // The same ask is used up: a second call with it asks again and does not run.
    const again = await server.runCardCall({ key, tool: 'save', args: { id: 1 }, askId });
    expect(again).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(1);
  });

  it('an ask made for other arguments, or a made-up ask, does not run the call', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession());
    server.setCardChoiceForTests(async () => 'allow');
    const asked = await server.runCardCall({ key, tool: 'save', args: { id: 1 } });
    const askId = (asked as { askId?: string }).askId ?? '';
    const other = await server.runCardCall({ key, tool: 'save', args: { id: 2 }, askId });
    expect(other).toMatchObject({ ok: false, code: 'needs_confirmation' });
    const forged = await server.runCardCall({ key, tool: 'save', args: { id: 1 }, askId: '0'.repeat(32) });
    expect(forged).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
  });

  it('a blocked tool is refused, even with an ask', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession());
    server.setCardChoiceForTests(async () => 'block');
    expect(await server.runCardCall({ key, tool: 'save', args: {}, askId: '0'.repeat(32) })).toMatchObject({ ok: false, code: 'refused' });
    expect(calls).toHaveLength(0);
  });

  it('a read on Allow runs without an ask', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession({ readOnly: true }));
    server.setCardChoiceForTests(async () => 'allow');
    expect(await server.runCardCall({ key, tool: 'list', args: {} })).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
  });
});

describe('the whole answer goes to the card (session outcome, server.ts)', () => {
  it('structuredContent, _meta and isError reach the card for its own call', async () => {
    const key = server.cardServerKey({ root: '/projects/alpha', scope: 'project', name: 'db', fingerprint: 'f1' });
    server.registerCardServer(key, 'db', fakeSession({ readOnly: true }));
    server.setCardChoiceForTests(async () => 'allow');
    const answer = await server.runCardCall({ key, tool: 'list', args: {} });
    expect(answer).toMatchObject({ ok: true, result: { structuredContent: { saved: true, id: 7 }, _meta: { source: 'fake' }, isError: false } });
  });
});

describe('a card call after the run starts the app again, through its own start and approval (server.ts)', () => {
  it('a call after the run ended starts the app again and runs the call', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'f1' });
    const revive = vi.fn(async () => {
      server.registerCardServer(key, 'db', fakeSession({ readOnly: true }));
      return null;
    });
    server.registerCardServer(key, 'db', { state: 'closed' } as unknown as McpSession, { revive, retire: async () => undefined });
    server.unregisterCardServer(key);
    server.setCardChoiceForTests(async () => 'allow');
    const answer = await server.runCardCall({ key, tool: 'list', args: {} });
    expect(revive).toHaveBeenCalledTimes(1);
    expect(answer).toMatchObject({ ok: true, text: 'saved' });
    server.setCardChoiceForTests(null);
  });

  it('when the app cannot start, the call says why in words, and the reason is the app\'s own', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'f2' });
    server.registerCardServer(key, 'db', { state: 'closed' } as unknown as McpSession, {
      revive: async () => 'the app is not approved to start: approve it on its row in Tool servers',
      retire: async () => undefined,
    });
    server.unregisterCardServer(key);
    const answer = await server.runCardCall({ key, tool: 'list', args: {} });
    expect(answer).toMatchObject({ ok: false, code: 'server_not_running' });
    expect((answer as { reason: string }).reason).toContain('not approved to start');
  });

  it('an app started for a card stops a minute after its last card call, and each call starts the minute again', async () => {
    vi.useFakeTimers();
    try {
      const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'f3' });
      const retire = vi.fn(async () => undefined);
      server.registerCardServer(key, 'db', { state: 'closed' } as unknown as McpSession, {
        revive: async () => {
          server.registerCardServer(key, 'db', fakeSession({ readOnly: true }));
          return null;
        },
        retire,
      });
      server.unregisterCardServer(key);
      server.setCardChoiceForTests(async () => 'allow');
      await server.runCardCall({ key, tool: 'list', args: {} });
      await vi.advanceTimersByTimeAsync(server.CARD_KEEP_MS - 1000);
      await server.runCardCall({ key, tool: 'list', args: {} });
      await vi.advanceTimersByTimeAsync(server.CARD_KEEP_MS - 1000);
      expect(retire).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(retire).toHaveBeenCalledTimes(1);
    } finally {
      server.setCardChoiceForTests(null);
      vi.useRealTimers();
    }
  });
});

describe("a card's call follows the project's permission rules, as a turn does (server.ts)", () => {
  it('a deny rule refuses a card call, even a read on Allow', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-root-'));
    const { saveRules } = await import('@/lib/code-space/runtime/permissionRules');
    await saveRules(root, { allow: [], ask: [], deny: ['mcp__db__list'] });
    const key = server.cardServerKey({ root, scope: 'user', name: 'db', fingerprint: 'r1' });
    server.registerCardServer(key, 'db', fakeSession({ readOnly: true }), undefined, root);
    server.setCardChoiceForTests(async () => 'allow');
    try {
      expect(await server.runCardCall({ key, tool: 'list', args: {} })).toMatchObject({ ok: false, code: 'refused' });
      expect(calls).toHaveLength(0);
    } finally {
      server.setCardChoiceForTests(null);
    }
  });

  it('a remembered allow rule lets a card call run that would otherwise ask', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-root-'));
    const { addAllowRule } = await import('@/lib/code-space/runtime/permissionRules');
    await addAllowRule(root, 'mcp__db__save');
    const key = server.cardServerKey({ root, scope: 'user', name: 'db', fingerprint: 'r2' });
    server.registerCardServer(key, 'db', fakeSession(), undefined, root);
    server.setCardChoiceForTests(async () => null);
    try {
      expect(await server.runCardCall({ key, tool: 'save', args: { id: 3 } })).toMatchObject({ ok: true });
      expect(calls).toEqual([{ tool: 'save', args: { id: 3 } }]);
    } finally {
      server.setCardChoiceForTests(null);
    }
  });

  it('without a rule, the same call still asks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-root-'));
    const key = server.cardServerKey({ root, scope: 'user', name: 'db', fingerprint: 'r3' });
    server.registerCardServer(key, 'db', fakeSession(), undefined, root);
    server.setCardChoiceForTests(async () => null);
    try {
      expect(await server.runCardCall({ key, tool: 'save', args: { id: 4 } })).toMatchObject({ ok: false, code: 'needs_confirmation' });
      expect(calls).toHaveLength(0);
    } finally {
      server.setCardChoiceForTests(null);
    }
  });
});

describe('a card opened after a restart starts its app again, or says in words why not (server.ts)', () => {
  it('the view starts the app through its own start and shows the page', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'v1' });
    const revive = vi.fn(async () => {
      server.registerCardServer(key, 'db', fakeSession({ html: '<p>back after restart</p>' }));
      return null;
    });
    server.registerCardServer(key, 'db', { state: 'closed' } as unknown as McpSession, { revive, retire: async () => undefined });
    server.unregisterCardServer(key);
    const view = await server.readView({ key, uri: 'ui://db/chart' });
    expect(revive).toHaveBeenCalledTimes(1);
    expect(view).toMatchObject({ ok: true, html: '<p>back after restart</p>' });
  });

  it('when the app will not start, the view says why in the app\'s own words', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'v2' });
    server.registerCardServer(key, 'db', { state: 'closed' } as unknown as McpSession, {
      revive: async () => 'the app is turned off on the Plugins page',
      retire: async () => undefined,
    });
    server.unregisterCardServer(key);
    const view = await server.readView({ key, uri: 'ui://db/chart' });
    expect(view).toMatchObject({ ok: false, code: 'server_not_running' });
    expect((view as { reason: string }).reason).toBe('The app is not running: the app is turned off on the Plugins page.');
  });

  it('with no record of the app, the view says what to do', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'db', fingerprint: 'v3' });
    const view = await server.readView({ key, uri: 'ui://db/chart' });
    expect(view).toMatchObject({ ok: false, code: 'server_not_running' });
    expect((view as { reason: string }).reason).toContain('send the request again in this chat');
  });
});
