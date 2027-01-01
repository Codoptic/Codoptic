import { MAX_DRAFT_CHARS, MAX_MESSAGE_BYTES } from './constants';
import { safeHost } from './csp';

/**
 * What a card may send the host, checked before anything is done. Everything else is dropped or refused with an error answer.
 * A message must carry the card's nonce, and the host checks it came from the card's own window (see AppCard.tsx).
 */
export type FrameRequest =
  | { kind: 'initialized' }
  | { kind: 'gone' }
  | { kind: 'call'; id: number | string; name: string; args: Record<string, unknown> }
  | { kind: 'text'; id: number | string; text: string }
  | { kind: 'network'; id: number | string; host: string }
  | { kind: 'unsupported'; id: number | string; method: string };

export type Parsed = { ok: true; request: FrameRequest } | { ok: false; reason: 'format' | 'size' | 'nonce' | 'params' };

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export function readFrameMessage(data: unknown, nonce: string): Parsed {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'format' };
  const m = data as Record<string, unknown>;
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string' || m.method.length > 64) return { ok: false, reason: 'format' };
  if (m.nonce !== nonce) return { ok: false, reason: 'nonce' };
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(m)).length;
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (size > MAX_MESSAGE_BYTES) return { ok: false, reason: 'size' };
  const params = m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};
  const method = m.method;
  if (method === 'ui/notifications/initialized') return { ok: true, request: { kind: 'initialized' } };
  if (method === 'ui/notifications/gone') return { ok: true, request: { kind: 'gone' } };
  if (m.id === undefined || m.id === null || (typeof m.id !== 'number' && typeof m.id !== 'string') || String(m.id).length > 64) {
    // A notification the host does not use: ignored.
    return { ok: false, reason: 'format' };
  }
  const id = m.id;
  if (method === 'tools/call') {
    const name = params.name;
    const args = params.arguments ?? {};
    if (typeof name !== 'string' || !TOOL_NAME.test(name)) return { ok: false, reason: 'params' };
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'call', id, name, args: args as Record<string, unknown> } };
  }
  if (method === 'ui/message') {
    const text = params.text;
    if (typeof text !== 'string' || text.length > MAX_DRAFT_CHARS) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'text', id, text } };
  }
  if (method === 'ui/request-network') {
    const host = typeof params.host === 'string' ? safeHost(params.host) : null;
    if (!host) return { ok: false, reason: 'params' };
    return { ok: true, request: { kind: 'network', id, host } };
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

export function okAnswer(id: number | string, result: unknown = {}) {
  return { jsonrpc: '2.0' as const, id, result };
}

export function errorAnswer(id: number | string, message: string, code = -32000) {
  return { jsonrpc: '2.0' as const, id, error: { code, message } };
}
