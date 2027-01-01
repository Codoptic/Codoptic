import { describe, expect, it, beforeEach } from 'vitest';
import { cardUriOf, isAppOnly, isAppVisible, isCardMime } from '../uri';
import { cardCsp, safeHost } from '../csp';
import { cardDocument } from '../document';
import { createRateLimiter, readFrameMessage } from '../messages';
import { planCardCall } from '../policy';
import { claimLive, isLive, liveCount, releaseLive, resetLiveForTests, stopAllLive, subscribeLive } from '../liveCards';
import { MAX_CARD_HTML_BYTES, MAX_LIVE_CARDS, MAX_MESSAGE_BYTES } from '../constants';


describe('app view declarations (uri.ts)', () => {
  it('reads a plain ui:// address and refuses others', () => {
    expect(cardUriOf({ ui: { resourceUri: 'ui://app/chart' } })).toBe('ui://app/chart');
    expect(cardUriOf({ ui: { resourceUri: 'https://evil.example/x' } })).toBeUndefined();
    expect(cardUriOf({ ui: { resourceUri: 'ui://app/../secret' } })).toBeUndefined();
    expect(cardUriOf({ ui: { resourceUri: 'ui://app/a b' } })).toBeUndefined();
    expect(cardUriOf(undefined)).toBeUndefined();
    expect(cardUriOf({ ui: 'text' })).toBeUndefined();
  });
  it('app visibility: a tool the view may call, and one for the view only', () => {
    expect(isAppVisible({ ui: { visibility: ['model', 'app'] } })).toBe(true);
    expect(isAppVisible({ ui: { visibility: ['model'] } })).toBe(false);
    // Omitted visibility means [model, app] in the specification, so the card may call the tool.
    expect(isAppVisible({})).toBe(true);
    expect(isAppVisible({ ui: {} })).toBe(true);
    expect(isAppOnly({ ui: { visibility: ['app'] } })).toBe(true);
    expect(isAppOnly({ ui: { visibility: ['model', 'app'] } })).toBe(false);
  });
  it('only the app MIME type counts as a view', () => {
    expect(isCardMime('text/html;profile=mcp-app')).toBe(true);
    expect(isCardMime('text/html')).toBe(false);
    expect(isCardMime('text/plain')).toBe(false);
  });
});

describe('the card policy (csp.ts)', () => {
  it('allows no network by default', () => {
    const csp = cardCsp();
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('https://');
    expect(csp).not.toMatch(/'self'|\*/);
  });
  it('allows only hosts the person approved, as https', () => {
    expect(cardCsp(['example.com'])).toContain('connect-src https://example.com');
    expect(cardCsp(['example.com'])).toContain('img-src data: blob: https://example.com');
  });
  it('refuses addresses, local names and wildcards', () => {
    expect(safeHost('127.0.0.1')).toBeNull();
    expect(safeHost('localhost')).toBeNull();
    expect(safeHost('app.internal')).toBeNull();
    expect(safeHost('*.example.com')).toBeNull();
    expect(safeHost('https://example.com/x')).toBeNull();
    expect(safeHost('Example.COM')).toBe('example.com');
    expect(cardCsp(['127.0.0.1'])).toContain("connect-src 'none'");
  });
});

describe('the frame document (document.ts)', () => {
  it('puts the CSP before the view, with no script of the host, and drops a refresh and a base address', () => {
    const built = cardDocument('<meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><p>hi</p>', []);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.srcDoc).toContain('Content-Security-Policy');
    expect(built.srcDoc).not.toMatch(/http-equiv="?refresh/i);
    expect(built.srcDoc).not.toContain('evil.example/"');
    expect(built.srcDoc.indexOf('Content-Security-Policy')).toBeLessThan(built.srcDoc.indexOf('<body>'));
    // The host injects no script: a card speaks the wire format itself, and window.codoptic does not exist.
    expect(built.srcDoc).not.toContain('<script>');
    expect(built.srcDoc).not.toContain('codoptic');
  });
  it('refuses a view over the size limit, and a view that asks for a password', () => {
    expect(cardDocument('x'.repeat(MAX_CARD_HTML_BYTES + 1), []).ok).toBe(false);
    expect(cardDocument('<input type="password">', []).ok).toBe(false);
    expect(cardDocument("<input type='PASSWORD'>", []).ok).toBe(false);
    expect(cardDocument('<input type="text">', []).ok).toBe(true);
  });
});

describe('messages from the frame, in the MCP Apps wire format (messages.ts)', () => {
  const rpc = (method: string, params: unknown, id?: number) => ({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) });
  it('reads the specification methods without any nonce', () => {
    expect(readFrameMessage(rpc('ui/initialize', { appCapabilities: {} }, 1))).toMatchObject({ ok: true, request: { kind: 'initialize', id: 1 } });
    expect(readFrameMessage(rpc('ui/notifications/initialized', {}))).toMatchObject({ ok: true, request: { kind: 'initialized' } });
    expect(readFrameMessage(rpc('tools/call', { name: 'refresh_chart', arguments: { a: 1 } }, 2))).toMatchObject({ ok: true, request: { kind: 'call', name: 'refresh_chart' } });
    expect(readFrameMessage(rpc('ui/message', { role: 'user', content: { type: 'text', text: 'hi' } }, 3))).toMatchObject({ ok: true, request: { kind: 'message', text: 'hi' } });
    expect(readFrameMessage(rpc('ui/message', { role: 'user', content: [{ type: 'text', text: 'hi' }] }, 3))).toMatchObject({ ok: true, request: { kind: 'message', text: 'hi' } });
    expect(readFrameMessage(rpc('ui/update-model-context', { content: [{ type: 'text', text: 'ctx' }] }, 4))).toMatchObject({ ok: true, request: { kind: 'context', text: 'ctx' } });
    expect(readFrameMessage(rpc('ui/open-link', { url: 'https://example.com' }, 5))).toMatchObject({ ok: true, request: { kind: 'link', url: 'https://example.com' } });
    expect(readFrameMessage(rpc('ui/notifications/size-changed', { width: 300, height: 200 }))).toMatchObject({ ok: true, request: { kind: 'size' } });
    expect(readFrameMessage(rpc('ping', {}, 6))).toMatchObject({ ok: true, request: { kind: 'ping', id: 6 } });
  });
  it('answers a display-mode request as inline, whatever mode it asks for', () => {
    const parsed = readFrameMessage({ jsonrpc: '2.0', id: 3, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } });
    expect(parsed).toEqual({ ok: true, request: { kind: 'displayMode', id: 3 } });
  });
  it('refuses a bad shape, and a message of the wrong content', () => {
    expect(readFrameMessage('text')).toMatchObject({ ok: false, reason: 'format' });
    expect(readFrameMessage({ jsonrpc: '1.0', id: 1, method: 'tools/call' })).toMatchObject({ ok: false, reason: 'format' });
    expect(readFrameMessage(rpc('tools/call', { name: 'a:b' }, 1))).toMatchObject({ ok: false, reason: 'params' });
    expect(readFrameMessage(rpc('tools/call', { name: 'ok', arguments: [] }, 1))).toMatchObject({ ok: false, reason: 'params' });
    expect(readFrameMessage(rpc('ui/message', { role: 'user', content: { type: 'image', data: 'x' } }, 2))).toMatchObject({ ok: false, reason: 'params' });
  });
  it('refuses a message over the size limit', () => {
    expect(readFrameMessage(rpc('tools/call', { name: 'ok', arguments: { blob: 'x'.repeat(MAX_MESSAGE_BYTES) } }, 1))).toMatchObject({ ok: false, reason: 'size' });
  });
  it('answers an unknown request as unsupported, and ignores unknown notifications', () => {
    expect(readFrameMessage(rpc('ui/something-new', {}, 9))).toMatchObject({ ok: true, request: { kind: 'unsupported', method: 'ui/something-new' } });
    expect(readFrameMessage(rpc('something/else', {}))).toMatchObject({ ok: true, request: { kind: 'unsupported', id: null } });
  });
  it('limits messages per second with an injected clock', () => {
    const limiter = createRateLimiter(3);
    expect([limiter.take(0), limiter.take(1), limiter.take(2), limiter.take(3)]).toEqual([true, true, true, false]);
    expect(limiter.take(1000)).toBe(true);
    expect(limiter.dropped).toBe(1);
  });
});

describe('the call policy (policy.ts)', () => {
  const base = { sameServer: true, appVisible: true, readOnly: true };
  it('refuses a tool of another server, or one the app view may not call', () => {
    expect(planCardCall({ ...base, sameServer: false, permission: 'allow' }).plan).toBe('refuse');
    expect(planCardCall({ ...base, appVisible: false, permission: 'allow' }).plan).toBe('refuse');
  });
  it('blocked refuses, and an unknown choice asks', () => {
    expect(planCardCall({ ...base, permission: 'block' }).plan).toBe('refuse');
    expect(planCardCall({ ...base, permission: 'ask' }).plan).toBe('ask');
    expect(planCardCall({ ...base, permission: 'nonsense' }).plan).toBe('ask');
  });
  it('a write asks even when it is allowed; a read is run when allowed', () => {
    expect(planCardCall({ ...base, permission: 'allow', readOnly: false }).plan).toBe('ask');
    expect(planCardCall({ ...base, permission: 'allow' }).plan).toBe('run');
  });
});

describe('live cards (liveCards.ts)', () => {
  beforeEach(() => resetLiveForTests());
  it('keeps at most three live; the oldest is parked and told', () => {
    const events: string[] = [];
    subscribeLive((e) => events.push(`${e.type}:${e.id}`));
    claimLive('a');
    claimLive('b');
    claimLive('c');
    expect(claimLive('d').evicted).toBe('a');
    expect(liveCount()).toBe(MAX_LIVE_CARDS);
    expect(isLive('a')).toBe(false);
    expect(events).toEqual(['evicted:a']);
  });
  it('a card used again is kept, and another is evicted instead', () => {
    claimLive('a');
    claimLive('b');
    claimLive('c');
    claimLive('a');
    expect(claimLive('d').evicted).toBe('b');
  });
  it('stop ends every live card and tells each', () => {
    const events: string[] = [];
    subscribeLive((e) => events.push(e.type));
    claimLive('a');
    claimLive('b');
    stopAllLive();
    expect(liveCount()).toBe(0);
    expect(events).toEqual(['stopped', 'stopped']);
  });
  it('release frees a place', () => {
    claimLive('a');
    releaseLive('a');
    expect(isLive('a')).toBe(false);
  });
});
