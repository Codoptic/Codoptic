import { describe, expect, it, beforeEach } from 'vitest';
import { cardUriOf, isAppOnly, isAppVisible, isCardMime } from '../uri';
import { cardCsp, safeHost } from '../csp';
import { cardDocument } from '../document';
import { bridgeFor } from '../bridge';
import { createRateLimiter, readFrameMessage } from '../messages';
import { planCardCall } from '../policy';
import { claimLive, isLive, liveCount, releaseLive, resetLiveForTests, stopAllLive, subscribeLive } from '../liveCards';
import { MAX_CARD_HTML_BYTES, MAX_LIVE_CARDS, MAX_MESSAGE_BYTES } from '../constants';

const NONCE = 'a'.repeat(32);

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
    expect(isAppVisible({})).toBe(false);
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
  it('puts the CSP and the bridge before the view, and drops a refresh and a base address', () => {
    const built = cardDocument('<meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><p>hi</p>', [], NONCE);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.srcDoc).toContain('Content-Security-Policy');
    expect(built.srcDoc).not.toMatch(/http-equiv="?refresh/i);
    expect(built.srcDoc).not.toContain('evil.example/"');
    expect(built.srcDoc.indexOf('Content-Security-Policy')).toBeLessThan(built.srcDoc.indexOf('<body>'));
    expect(built.srcDoc).toContain(`"${NONCE}"`);
  });
  it('refuses a view over the size limit, and a view that asks for a password', () => {
    expect(cardDocument('x'.repeat(MAX_CARD_HTML_BYTES + 1), [], NONCE).ok).toBe(false);
    const pw = cardDocument('<input type="password">', [], NONCE);
    expect(pw.ok).toBe(false);
    expect(cardDocument('<input type=\'PASSWORD\'>', [], NONCE).ok).toBe(false);
    expect(cardDocument('<input type="text">', [], NONCE).ok).toBe(true);
  });
  it('the bridge takes only a hex nonce', () => {
    expect(() => bridgeFor('x"; alert(1); "')).toThrow();
    expect(bridgeFor(NONCE)).toContain(NONCE);
  });
});

describe('messages from the frame (messages.ts)', () => {
  it('accepts a call, a draft and a network ask that carry the nonce', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'refresh_chart', arguments: { a: 1 } }, nonce: NONCE }, NONCE)).toMatchObject({ ok: true, request: { kind: 'call', name: 'refresh_chart' } });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 2, method: 'ui/message', params: { text: 'hi' }, nonce: NONCE }, NONCE)).toMatchObject({ ok: true, request: { kind: 'text' } });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 3, method: 'ui/request-network', params: { host: 'example.com' }, nonce: NONCE }, NONCE)).toMatchObject({ ok: true, request: { kind: 'network', host: 'example.com' } });
  });
  it('refuses a message without the nonce, or from a bad shape', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }, NONCE)).toMatchObject({ ok: false, reason: 'nonce' });
    expect(readFrameMessage('text', NONCE)).toMatchObject({ ok: false, reason: 'format' });
    expect(readFrameMessage({ jsonrpc: '1.0', id: 1, method: 'tools/call', nonce: NONCE }, NONCE)).toMatchObject({ ok: false, reason: 'format' });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'a:b' }, nonce: NONCE }, NONCE)).toMatchObject({ ok: false, reason: 'params' });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ok', arguments: [] }, nonce: NONCE }, NONCE)).toMatchObject({ ok: false, reason: 'params' });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 2, method: 'ui/request-network', params: { host: '10.0.0.1' }, nonce: NONCE }, NONCE)).toMatchObject({ ok: false, reason: 'params' });
  });
  it('refuses a message over the size limit', () => {
    const big = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ok', arguments: { blob: 'x'.repeat(MAX_MESSAGE_BYTES) } }, nonce: NONCE };
    expect(readFrameMessage(big, NONCE)).toMatchObject({ ok: false, reason: 'size' });
  });
  it('answers an unknown request as unsupported, and ignores unknown notifications', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', id: 9, method: 'ui/open-link', params: {}, nonce: NONCE }, NONCE)).toMatchObject({ ok: true, request: { kind: 'unsupported', method: 'ui/open-link' } });
    expect(readFrameMessage({ jsonrpc: '2.0', method: 'something/else', params: {}, nonce: NONCE }, NONCE).ok).toBe(false);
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
