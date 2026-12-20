import { describe, expect, it } from 'vitest';
import type { PatchHistoryEntry } from '@/lib/code-space/core';
import { confirmPatchHistory } from '../agentRunFeed';
import { buildAgentTimeline } from '../agentTimeline';
import { handleAgentEvent, handleValidationEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

// Live UI bugs seen on 20 Dec 2026 in a Confirm-mode run:
// - after "Confirm & validate" each file showed two cards, one APPLIED and one still PENDING with Accept and Reject;
// - a steer sent during validation answered 200 and left the queue, but never appeared in the chat;
// - a steer that no step read (validation passed, so no repair ran) disappeared without a word.

type Event = Parameters<typeof handleValidationEvent>[0];
const steering = (type: string, payload: unknown) => ({ type: 'structured_event', event: { id: `e:${type}`, type, runId: 'run:1', payload, createdAt: 1 } }) as Event;

describe('a steer sent while a run validates', () => {
  it('appears in the chat when the repair step reads it', () => {
    const env = makeEnv();
    handleValidationEvent(steering('user.steering', { messages: [{ id: 's1', text: 'keep the add test unchanged', createdAt: 5 }] }), env.deps, env.state);
    const user = env.getSession().messages.filter((m) => m.role === 'user');
    expect(user.map((m) => m.content)).toEqual(['keep the add test unchanged']);
    expect(user[0]?.id).toBe('steer:s1');
  });

  it('is reported, not dropped, when the run ends before any step read it', () => {
    for (const handler of [handleValidationEvent, handleAgentEvent]) {
      const env = makeEnv();
      handler(steering('user.steering.undelivered', { messages: ['keep the add test unchanged'] }), env.deps, env.state);
      const notes = env.getSession().messages.filter((m) => m.role === 'system').map((m) => m.content);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatch(/not delivered/i);
      expect(notes[0]).toContain('keep the add test unchanged');
    }
  });

  it('shows the report in the panel, as a notice and not an error', () => {
    const env = makeEnv();
    handleValidationEvent(steering('user.steering.undelivered', { messages: ['keep the add test unchanged'] }), env.deps, env.state);
    const items = buildAgentTimeline({ session: env.getSession(), pendingDiffs: [], appliedDiffs: [] });
    const shown = items.filter((item) => 'text' in item && typeof item.text === 'string' && /Not delivered/.test(item.text));
    expect(shown.map((item) => item.kind)).toEqual(['status_summary']);
  });

  it('reports nothing when every message was delivered', () => {
    const env = makeEnv();
    handleValidationEvent(steering('user.steering.undelivered', { messages: [] }), env.deps, env.state);
    expect(env.getSession().messages).toHaveLength(0);
  });
});

describe('Confirm & validate', () => {
  const entry = (patchId: string, filePath: string, status: PatchHistoryEntry['status']) =>
    ({ patchId, batchId: patchId, filePath, status, added: 1, removed: 0, hunks: 1, diff: '', explanation: '', createdAt: 1 }) as unknown as PatchHistoryEntry;

  it('marks the confirmed files applied, so no card for them still offers Accept and Reject', () => {
    const history = [entry('p1', 'math.mjs', 'pending'), entry('p2', 'test/math.test.mjs', 'pending'), entry('p3', 'other.mjs', 'pending')];
    const next = confirmPatchHistory(history, ['math.mjs', 'test/math.test.mjs']);
    expect(next.map((p) => `${p.filePath}:${p.status}`)).toEqual(['math.mjs:applied', 'test/math.test.mjs:applied', 'other.mjs:pending']);
  });

  it('leaves a rejected or failed entry as it was', () => {
    const history = [entry('p1', 'math.mjs', 'rejected'), entry('p2', 'math.mjs', 'failed')];
    expect(confirmPatchHistory(history, ['math.mjs']).map((p) => p.status)).toEqual(['rejected', 'failed']);
  });
});
