import { describe, expect, it } from 'vitest';
import type { CodeSpaceAgentSession, CodeSpaceMessage, CodeSpaceToolCall } from '@/lib/code-space/core';
import { buildBranchSession, planBranch } from '../branchConversation';
import { createSession } from '../helpers';

const msg = (id: string, role: CodeSpaceMessage['role'], createdAt: number): CodeSpaceMessage => ({ id, role, content: id, createdAt });
const tool = (id: string, createdAt: number): CodeSpaceToolCall => ({ id, name: 'read_file', status: 'success', summary: '', createdAt, updatedAt: createdAt });

function session(overrides: Partial<CodeSpaceAgentSession> = {}): CodeSpaceAgentSession {
  return {
    ...createSession('p1', 'Fix login'),
    messages: [
      msg('u1', 'user', 1),
      msg('a1', 'assistant', 2),
      msg('u2', 'user', 10),
      msg('a2a', 'assistant', 11),
      msg('a2b', 'assistant', 13),
      msg('u3', 'user', 20),
      msg('a3', 'assistant', 21),
    ],
    toolCalls: [tool('t1', 3), tool('t2', 12), tool('t3', 22)],
    status: 'idle',
    ...overrides,
  };
}

describe('planBranch', () => {
  it('branches from a prompt, keeping it and everything before, with its position among the prompts', () => {
    expect(planBranch(session(), 'u2')).toEqual({ ok: true, cutIndex: 2, ordinal: 2, includeReply: false });
  });

  it('branches from the last reply of a turn, keeping the whole turn', () => {
    expect(planBranch(session(), 'a2b')).toEqual({ ok: true, cutIndex: 4, ordinal: 2, includeReply: true });
    expect(planBranch(session(), 'a3')).toEqual({ ok: true, cutIndex: 6, ordinal: 3, includeReply: true });
  });

  it('does not branch from a reply that more work followed in its turn', () => {
    const plan = planBranch(session(), 'a2a');
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toMatch(/last reply of a turn/);
  });

  it('does not branch from the last reply while a run is still writing it, but does once the turn is closed', () => {
    const running = session({ status: 'running' });
    expect(planBranch(running, 'a3').ok).toBe(false);
    expect(planBranch(session({ status: 'running' }), 'u3').ok).toBe(true);
    const closedWhileRunning = session({ status: 'running', messages: [...session().messages, msg('u4', 'user', 30)] });
    expect(planBranch(closedWhileRunning, 'a3').ok).toBe(true);
  });

  it('refuses messages that cannot start a branch, and messages that are gone', () => {
    const withTool = session({ messages: [msg('u1', 'user', 1), msg('r1', 'reasoning', 2), msg('s1', 'system', 3)] });
    expect(planBranch(withTool, 'r1').ok).toBe(false);
    expect(planBranch(withTool, 's1').ok).toBe(false);
    const gone = planBranch(session(), 'nope');
    expect(gone.ok).toBe(false);
    if (!gone.ok) expect(gone.reason).toMatch(/no longer in this conversation/);
  });
});

describe('buildBranchSession', () => {
  it('keeps the messages up to the cut and the tool calls that finished before it, and resets the run state', () => {
    const original = session({ runInfo: undefined, runCursor: { runId: 'r9', sequence: 40 }, followRunId: 'r9', connectionLost: true, queuedMessages: [{ id: 'q', text: 'later' }] });
    const branch = buildBranchSession({ original, cutIndex: 4, id: 'session:branch', now: 99, carriedMemory: true });
    expect(branch.id).toBe('session:branch');
    expect(branch.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2a', 'a2b']);
    expect(branch.toolCalls.map((c) => c.id)).toEqual(['t1', 't2']);
    expect(branch.toolCallCount).toBe(2);
    expect(branch.status).toBe('idle');
    expect(branch.runCursor).toBeUndefined();
    expect(branch.followRunId).toBeUndefined();
    expect(branch.connectionLost).toBe(false);
    expect(branch.queuedMessages).toEqual([]);
    expect(branch.filesChanged).toEqual([]);
    expect(branch.createdAt).toBe(99);
    expect(branch.title).toBe('Fix login (branch)');
    expect(branch.forkedFrom).toEqual({ sessionId: original.id, title: 'Fix login', carriedMemory: true });
  });

  it('does not change the original conversation', () => {
    const original = session();
    const snapshot = JSON.stringify(original);
    buildBranchSession({ original, cutIndex: 0, id: 'session:b', now: 1, carriedMemory: false });
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it('records that the agent memory did not come across', () => {
    const branch = buildBranchSession({ original: session(), cutIndex: 0, id: 'session:b', now: 1, carriedMemory: false });
    expect(branch.forkedFrom?.carriedMemory).toBe(false);
  });
});
