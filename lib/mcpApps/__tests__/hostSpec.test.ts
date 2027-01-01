import { describe, expect, it } from 'vitest';
import { clampCardHeight, initializeResult, readFrameMessage } from '../messages';
import { CARD_MAX_HEIGHT_PX, CARD_MIN_HEIGHT_PX, TEARDOWN_WAIT_MS } from '../constants';

/** The host's answers as the specification writes them (refs/mcp-apps-spec.mdx, the host capabilities and context, lines 533 to 660). */
describe('the host answers ui/initialize as the specification writes it (messages.ts)', () => {
  const result = initializeResult({ dark: true, locale: 'en-AU', timeZone: 'Australia/Sydney', touch: false, hover: true, maxHeight: CARD_MAX_HEIGHT_PX });

  it('claims only the capabilities it has: links and tool calls through the host', () => {
    expect(result.hostCapabilities).toEqual({ openLinks: {}, serverTools: {} });
    expect(result.hostCapabilities).not.toHaveProperty('message');
    expect(result.hostCapabilities).not.toHaveProperty('updateModelContext');
    expect(result.hostCapabilities).not.toHaveProperty('sandbox');
  });

  it('gives the host context the specification names: theme, inline mode, container, locale, time zone and device', () => {
    expect(result.protocolVersion).toBe('2026-01-26');
    expect(result.hostInfo).toEqual({ name: 'Codoptic', version: '1' });
    expect(result.hostContext).toMatchObject({
      theme: 'dark',
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: { maxHeight: CARD_MAX_HEIGHT_PX },
      locale: 'en-AU',
      timeZone: 'Australia/Sydney',
      platform: 'web',
      deviceCapabilities: { touch: false, hover: true },
    });
  });

  it('a view\'s own size report sets the height, up to the fixed limit and down to the least', () => {
    expect(clampCardHeight(300, CARD_MIN_HEIGHT_PX, CARD_MAX_HEIGHT_PX)).toBe(300);
    expect(clampCardHeight(9000, CARD_MIN_HEIGHT_PX, CARD_MAX_HEIGHT_PX)).toBe(CARD_MAX_HEIGHT_PX);
    expect(clampCardHeight(3, CARD_MIN_HEIGHT_PX, CARD_MAX_HEIGHT_PX)).toBe(CARD_MIN_HEIGHT_PX);
    expect(clampCardHeight(Number.NaN, CARD_MIN_HEIGHT_PX, CARD_MAX_HEIGHT_PX)).toBe(CARD_MIN_HEIGHT_PX);
  });

  it('a size report with the height only is read (the specification allows a view to leave the width out)', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 180 } })).toEqual({ ok: true, request: { kind: 'size', height: 180 } });
  });

  it('the answer to the host\'s teardown request is read, so the frame can go at once', () => {
    expect(readFrameMessage({ jsonrpc: '2.0', id: 'teardown-1', result: {} })).toEqual({ ok: true, request: { kind: 'response', id: 'teardown-1', ok: true } });
    expect(readFrameMessage({ jsonrpc: '2.0', id: 'teardown-1', error: { code: -32000, message: 'no' } })).toMatchObject({ ok: true, request: { kind: 'response', ok: false } });
  });

  it('teardown waits at most one second for the answer', () => {
    expect(TEARDOWN_WAIT_MS).toBe(1000);
  });
});
