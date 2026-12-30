import { describe, expect, it } from 'vitest';
import { foldReplyMark, replyRunOf } from '../replyMarks';
import type { CodeSpaceMessage } from '../core';

const msg = (id: string, role: CodeSpaceMessage['role'], metadata?: CodeSpaceMessage['metadata']): CodeSpaceMessage =>
  ({ id, role, content: `${role} ${id}`, createdAt: 1, ...(metadata ? { metadata } : {}) }) as CodeSpaceMessage;

describe('replyRunOf: which run a reply belongs to, and whether it is the run’s last reply', () => {
  it('finds the run from the user message before the reply, and marks the last reply of the run', () => {
    const messages = [msg('u1', 'user', { runId: 'run-1' }), msg('a1', 'assistant'), msg('a2', 'assistant'), msg('u2', 'user')];
    expect(replyRunOf(messages, 'a1')).toEqual({ runId: 'run-1', final: false });
    expect(replyRunOf(messages, 'a2')).toEqual({ runId: 'run-1', final: true });
  });

  it('gives nothing for a reply with no run, such as an old reply', () => {
    const messages = [msg('u1', 'user'), msg('a1', 'assistant')];
    expect(replyRunOf(messages, 'a1')).toBeNull();
    expect(replyRunOf(messages, 'missing')).toBeNull();
  });

  it('does not reach past a message the person sent with no run', () => {
    const messages = [msg('u1', 'user', { runId: 'run-1' }), msg('a0', 'assistant'), msg('u2', 'user'), msg('a1', 'assistant')];
    expect(replyRunOf(messages, 'a1')).toBeNull();
  });
});

describe('foldReplyMark: the mark a run’s events hold', () => {
  const event = (payload: unknown, createdAt = 5) => ({ type: 'reply.feedback', payload, createdAt }) as never;

  it('takes the last mark, with its reason and time', () => {
    expect(foldReplyMark([event({ rating: 'good' }, 3), event({ rating: 'bad', reason: 'Skipped tests' }, 7)])).toEqual({ rating: 'bad', reason: 'Skipped tests', at: 7 });
  });

  it('is empty after a clear, and when there are no marks', () => {
    expect(foldReplyMark([event({ rating: 'bad', reason: 'x' }, 2), event({})])).toBeNull();
    expect(foldReplyMark([])).toBeNull();
  });
});
