import { MAX_DRAFT_CHARS, MAX_MESSAGE_BYTES } from './constants';

/**
 * The messages a view may send the host, in the MCP Apps wire format (apps.mdx, protocolVersion 2026-01-26). A card written
 * to the specification sends these with no nonce, so the host trusts the frame's own window (event.source) instead, and it
 * checks the shape, size and rate of every message. Anything else is refused with a JSON-RPC error answer.
 *
 * The specification says the host sends nothing to the view before it receives ui/notifications/initialized.
 */
export const PROTOCOL_VERSION = '2026-01-26';

export type FrameRequest =
  | { kind: 'initialize'; id: number | string }
  | { kind: 'initialized' }
  | { kind: 'call'; id: number | string; name: string; args: Record<string, unknown> }
  | { kind: 'message'; id: number | string; text: string }
  | { kind: 'context'; id: number | string; text: string }
  | { kind: 'link'; id: number | string; url: string }
  | { kind: 'size'; height: number; width?: number }
  | { kind: 'ping'; id: number | string }
  | { kind: 'displayMode'; id: number | string }
  | { kind: 'response'; id: number | string; ok: boolean }
  | { kind: 'unsupported'; id: number | string | null; method: string };

export type Parsed = { ok: true; request: FrameRequest } | { ok: false; reason: 'format' | 'size' | 'params' };

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** Plain text from a ui/message or ui/update-model-context content block (a single object or a list, as the specification allows). */
function textOf(content: unknown): string | null {
  const blocks = Array.isArray(content) ? content : [content];
  const parts: string[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') return null;
    const b = block as Record<string, unknown>;
    if (b.type !== 'text' || typeof b.text !== 'string') return null;
    parts.push(b.text);
  }
  return parts.join('\n');
}

export function readFrameMessage(data: unknown): Parsed {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'format' };
  const m = data as Record<string, unknown>;
  if (m.jsonrpc !== '2.0') return { ok: false, reason: 'format' };
  // An answer to a request the host made (ui/resource-teardown): an id, and a result or an error, and no method.
  if (m.method === undefined && (typeof m.id === 'number' || typeof m.id === 'string') && String(m.id).length <= 64 && ('result' in m || 'error' in m)) {
    return { ok: true, request: { kind: 'response', id: m.id, ok: 'result' in m } };
  }
  if (typeof m.method !== 'string' || m.method.length > 64) return { ok: false, reason: 'format' };
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(m)).length;
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (size > MAX_MESSAGE_BYTES) return { ok: false, reason: 'size' };
  const params = m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};
  const hasId = m.id !== undefined && m.id !== null;
  const id = (typeof m.id === 'number' || typeof m.id === 'string') && String(m.id).length <= 64 ? m.id : null;
  if (hasId && id === null) return { ok: false, reason: 'format' };
  const method = m.method;

  if (method === 'ui/notifications/initialized') return { ok: true, request: { kind: 'initialized' } };
  if (method === 'ui/notifications/size-changed') {
    // The specification: width and height are pixels; a view may leave one out (null), so only the height is needed to size the frame.
    const height = Number(params.height);
    if (!Number.isFinite(height)) return { ok: false, reason: 'params' };
    const width = params.width === undefined || params.width === null ? Number.NaN : Number(params.width);
    return { ok: true, request: { kind: 'size', height, ...(Number.isFinite(width) ? { width } : {}) } };
  }
  if (id === null) return { ok: true, request: { kind: 'unsupported', id: null, method } };
  if (method === 'ui/initialize') return { ok: true, request: { kind: 'initialize', id } };
  if (method === 'ping') return { ok: true, request: { kind: 'ping', id } };
  // A card is always shown inline in the chat: whatever mode it asks for, the answer is inline.
  if (method === 'ui/request-display-mode') return { ok: true, request: { kind: 'displayMode', id } };
  if (method === 'tools/call') {
    const name = params.name;
    const args = params.arguments ?? {};
    if (typeof name !== 'string' || !TOOL_NAME.test(name)) return { ok: false, reason: 'params' };
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'call', id, name, args: args as Record<string, unknown> } };
  }
  if (method === 'ui/message') {
    const text = textOf(params.content);
    if (text === null || text.length > MAX_DRAFT_CHARS) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'message', id, text } };
  }
  if (method === 'ui/update-model-context') {
    const text = params.content === undefined ? '' : textOf(params.content);
    if (text === null || text.length > MAX_DRAFT_CHARS) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'context', id, text } };
  }
  if (method === 'ui/open-link') {
    if (typeof params.url !== 'string' || params.url.length > 2000) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'link', id, url: params.url } };
  }
  return { ok: true, request: { kind: 'unsupported', id, method } };
}

/** A sliding one-second budget of messages. The clock is passed in, so a test can run it without waiting. */
export function createRateLimiter(perSecond: number) {
  const times: number[] = [];
  let dropped = 0;
  return {
    take(now: number): boolean {
      while (times.length && now - (times[0] ?? now) >= 1000) times.shift();
      if (times.length >= perSecond) {
        dropped += 1;
        return false;
      }
      times.push(now);
      return true;
    },
    get dropped() {
      return dropped;
    },
  };
}

/**
 * The answer to ui/initialize, as the specification writes it: this host's capabilities (openLinks, and tool calls through the host)
 * and its context. Nothing is claimed that the host does not do: no logs, no resource reads, no sandbox permissions, no network.
 */
export function initializeResult(env: { dark: boolean; locale: string; timeZone?: string; touch: boolean; hover: boolean; maxHeight: number }) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    hostInfo: { name: 'Codoptic', version: '1' },
    hostCapabilities: { openLinks: {}, serverTools: {} },
    hostContext: {
      theme: env.dark ? ('dark' as const) : ('light' as const),
      displayMode: 'inline' as const,
      availableDisplayModes: ['inline'],
      containerDimensions: { maxHeight: env.maxHeight },
      locale: env.locale,
      ...(env.timeZone ? { timeZone: env.timeZone } : {}),
      userAgent: 'Codoptic',
      platform: 'web' as const,
      deviceCapabilities: { touch: env.touch, hover: env.hover },
    },
  };
}

/** A height a view reports, kept between the least and the most a card may be. A value that is not a number is not a height. */
export function clampCardHeight(height: number, min: number, max: number): number {
  if (!Number.isFinite(height)) return min;
  return Math.round(Math.min(max, Math.max(min, height)));
}

/**
 * The height a card takes after a size report. A shrink is held while the pointer is over the card (hovering), so a button the
 * person is about to press does not move under the pointer; a grow applies at once. `apply` is the height now, `hold` the one
 * waiting for the pointer to leave.
 */
export function settleHeight(current: number, reported: number, limits: { min: number; max: number; hovering: boolean }): { apply: number | null; hold: number | null } {
  const next = clampCardHeight(reported, limits.min, limits.max);
  if (limits.hovering && next < current) return { apply: null, hold: next };
  return { apply: next, hold: null };
}

/** The theme a card is told: Codoptic's own setting (the document's data-theme, set from the person's preference), else the system's. */
export function themeOfDocument(dataTheme: string | undefined, prefersDark: boolean): 'light' | 'dark' {
  if (dataTheme === 'light' || dataTheme === 'dark') return dataTheme;
  return prefersDark ? 'dark' : 'light';
}

export function okAnswer(id: number | string, result: unknown = {}) {
  return { jsonrpc: '2.0' as const, id, result };
}

/** -32601 is "method not found" in JSON-RPC 2.0; the specification's own errors use -32000 (implementation-defined). */
export function errorAnswer(id: number | string, message: string, code = -32000) {
  return { jsonrpc: '2.0' as const, id, error: { code, message } };
}
