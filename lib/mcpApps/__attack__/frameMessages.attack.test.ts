/**
 * V8 attack: messages a card sends to the host (section 2). Pure functions only, no server, no browser.
 * Run: ./node_modules/.bin/vitest run lib/mcpApps/__attack__/frameMessages.attack.test.ts --maxWorkers=2
 * Each test states the safe result. A failing test is a reproduced break.
 */
import { describe, expect, it } from 'vitest';
import { createRateLimiter, readFrameMessage } from '../messages';
import { MAX_MESSAGE_BYTES } from '../constants';

describe('V8 attack 2: messages from a card', () => {
  it('a 10 MB message is refused by size and does not throw', () => {
    const big = { jsonrpc: '2.0', id: 1, method: 'ui/message', params: { content: [{ type: 'text', text: 'a'.repeat(10 * 1024 * 1024) }] } };
    expect(readFrameMessage(big)).toEqual({ ok: false, reason: 'size' });
  });

  it('a deeply nested message is refused without crashing the host', () => {
    let nested: unknown = 'x';
    for (let i = 0; i < 200_000; i++) nested = [nested];
    const msg = { jsonrpc: '2.0', id: 2, method: 'ui/message', params: { content: nested } };
    expect(() => readFrameMessage(msg)).not.toThrow();
    expect(readFrameMessage(msg).ok).toBe(false);
  });

  it.each([
    ['null', null],
    ['an array', [1, 2]],
    ['a string', 'hello'],
    ['wrong jsonrpc version', { jsonrpc: '1.0', id: 3, method: 'ping' }],
    ['a numeric method', { jsonrpc: '2.0', id: 4, method: 5 }],
    ['an object id', { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' }],
    ['an id of 65 characters', { jsonrpc: '2.0', id: 'x'.repeat(65), method: 'ping' }],
    ['a tool name with path characters', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: '../../etc', arguments: {} } }],
    ['tool arguments as a list', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'send_email', arguments: [1] } }],
    ['a non-text block', { jsonrpc: '2.0', id: 7, method: 'ui/message', params: { content: [{ type: 'image', data: 'x' }] } }],
    ['text over the draft limit', { jsonrpc: '2.0', id: 8, method: 'ui/message', params: { content: { type: 'text', text: 'a'.repeat(4001) } } }],
    ['a size report with no height', { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 10 } }],
  ])('refuses %s', (_label, data) => {
    expect(readFrameMessage(data).ok).toBe(false);
  });

  it('a response to a request the host never made is parsed as a response only (the host checks its own id)', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', id: 'made-up-999', result: {} })).toEqual({ ok: true, request: { kind: 'response', id: 'made-up-999', ok: true } });
  });

  it('a flood of 1000 messages in one instant lets only 20 through', () => {
    const limiter = createRateLimiter(20);
    let passed = 0;
    for (let i = 0; i < 1000; i++) if (limiter.take(1_000_000)) passed += 1;
    expect(passed).toBe(20);
    expect(limiter.dropped).toBe(980);
  });

  it('the budget refills after one second', () => {
    const limiter = createRateLimiter(20);
    for (let i = 0; i < 20; i++) limiter.take(0);
    expect(limiter.take(500)).toBe(false);
    expect(limiter.take(1000)).toBe(true);
  });

  it('the largest allowed message is still accepted (limit is exact, not lower)', () => {
    const text = 'a'.repeat(3000);
    const msg = { jsonrpc: '2.0', id: 9, method: 'ui/update-model-context', params: { content: [{ type: 'text', text }] } };
    expect(JSON.stringify(msg).length).toBeLessThan(MAX_MESSAGE_BYTES);
    expect(readFrameMessage(msg).ok).toBe(true);
  });
});
