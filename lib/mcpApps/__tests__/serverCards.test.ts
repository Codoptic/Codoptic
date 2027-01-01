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
