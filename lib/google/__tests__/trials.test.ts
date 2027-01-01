/**
 * C2 (part): seeded random mixes of the rules that must hold in any order. Fixed seed, so a failure can be replayed.
 *  - a send, a delete or a purchase never runs without a question, at any level, read-only or not;
 *  - a read never asks at any level;
 *  - a change that may have gone through is never told to be tried again, whatever the fault.
 */
import { describe, expect, it } from 'vitest';
import { AppRun } from '../../code-space/runtime/mcp/appRun';
import type { AutonomyLevel } from '../../code-space/domain';
import { GOOGLE_BUILTIN_NAME } from '../codeSpec';
import { api, resolve, type GoogleDeps, type Session } from '../client';

/** A small seeded generator (mulberry32): the same seed gives the same mix. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEVELS: AutonomyLevel[] = ['suggest_only', 'approval_required', 'auto_safe_tools', 'full_access_local'];
const SAMPLES: Array<{ tool: string; input: unknown; kind: 'read' | 'change' | 'send' | 'delete' }> = [
  { tool: 'gmail_send', input: { to: ['a@example.com'], subject: 's', body: 'b' }, kind: 'send' },
  { tool: 'gcal_add', input: { title: 't', start: '2027-01-05T10:00:00+11:00', end: '2027-01-05T11:00:00+11:00', invitees: ['a@example.com'] }, kind: 'send' },
  { tool: 'gcal_delete', input: { id: 'evt1' }, kind: 'delete' },
  { tool: 'gmail_draft', input: { to: ['a@example.com'], subject: 's', body: 'b' }, kind: 'change' },
  { tool: 'gcal_add', input: { title: 't', start: '2027-01-05T10:00:00+11:00', end: '2027-01-05T11:00:00+11:00' }, kind: 'change' },
  { tool: 'gcal_events', input: { from: '2027-01-01T00:00:00+11:00', to: '2027-01-02T00:00:00+11:00' }, kind: 'read' },
  { tool: 'drive_search', input: { query: 'plan' }, kind: 'read' },
];

describe('seeded mixes of Code’s Google rules (C2, part)', () => {
  it('200 mixes: a send or delete never runs unasked; a read never asks; a change asks only at suggest-only', () => {
    const next = rng(20270101);
    const run = new AppRun(new Map(), [], () => new Set());
    for (let i = 0; i < 200; i += 1) {
      const sample = SAMPLES[Math.floor(next() * SAMPLES.length)]!;
      const level = LEVELS[Math.floor(next() * LEVELS.length)]!;
      const readOnly = next() < 0.3;
      const gate = run.gateFor(`mcp__${GOOGLE_BUILTIN_NAME}__${sample.tool}`, level, readOnly, sample.input);
      if (sample.kind === 'send' || sample.kind === 'delete') {
        if (readOnly) expect(gate.action).toBe('refuse');
        else expect(gate.action).toBe('ask_every_time');
      }
      if (sample.kind === 'read') expect(gate.action).toBe('run');
      if (sample.kind === 'change' && !readOnly) expect(gate.action).toBe(level === 'suggest_only' ? 'ask' : 'run');
    }
  });

  it('200 mixes of faults on a change: never told to try again, and sent once', async () => {
    const next = rng(7);
    const faults = ['timeout', 'cut', 'http500', 'http403', 'http429'] as const;
    for (let i = 0; i < 200; i += 1) {
      const fault = faults[Math.floor(next() * faults.length)];
      const calls: string[] = [];
      const fetchImpl = async (url: string | URL | Request) => {
        const u = String(url);
        calls.push(u);
        if (fault === 'timeout') return new Promise<Response>((_, reject) => setTimeout(() => reject(new Error('aborted')), 1));
        if (fault === 'cut') throw new TypeError('socket closed');
        if (fault === 'http500') return new Response('boom', { status: 500 });
        if (fault === 'http403') return new Response('{}', { status: 403 });
        return new Response('{}', { status: 429 });
      };
      const deps: GoogleDeps = { fetch: fetchImpl as unknown as typeof fetch, secrets: { get: async () => 'x' } as never, timeoutMs: 50, now: () => 0 };
      const session: Session = { token: { value: 'token-from-memory', expiresAt: Number.MAX_SAFE_INTEGER } };
      let message = '';
      try {
        await api(resolve(deps), session, 'POST', 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { raw: 'x' });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      if (fault === 'timeout' || fault === 'cut' || fault === 'http500') {
        expect(message).toContain('It is not known whether Google did this');
        expect(message).not.toContain('try again');
      }
      expect(calls).toHaveLength(1);
    }
  });
});
