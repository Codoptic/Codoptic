import { describe, expect, it } from 'vitest';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import { standing, toContinue } from '../ContinueList';

const item = (sessionId: string, state: ConversationState['state'], updatedAt: number, more: Partial<ConversationState> = {}): ConversationState => ({ sessionId, runId: `run:${sessionId}`, projectRoot: '/w', projectName: 'w', title: sessionId, request: sessionId, mode: 'code', state, startedAt: 0, updatedAt, ...more });

describe('the sessions on the first page', () => {
  it('puts what needs an answer first, then what works, then the newest, and leaves out what cannot or should not be opened', () => {
    const list = [item('old', 'done', 1), item('new', 'done', 9), item('ask', 'waiting', 2), item('busy', 'working', 3), item('away', 'done', 10, { archived: true }), item('gone', 'done', 11, { folderGone: true }), item('child', 'working', 12, { startedBy: 'busy' })];
    expect(toContinue(list).map((one) => one.sessionId)).toEqual(['ask', 'busy', 'new', 'old']);
  });

  it('does not call a run done when its result still has to be looked at', () => {
    expect(standing('done', true).word).toBe('Check result');
    expect(standing('done').word).toBe('Done');
  });

  it('stays short', () => {
    expect(toContinue(Array.from({ length: 30 }, (_, n) => item(`s${n}`, 'done', n)))).toHaveLength(6);
  });
});
