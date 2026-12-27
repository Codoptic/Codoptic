import { describe, expect, it } from 'vitest';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import { sessionFromElsewhere } from '../workspace/helpers';

const state = { sessionId: 's1', runId: 'r1', projectRoot: '/p', projectName: 'p', title: 'Fix it', request: 'Fix it', mode: 'code', state: 'done', startedAt: 1, updatedAt: 2 } as ConversationState;

describe('a conversation started on the phone', () => {
  it('keeps the agent that did its work, and Codoptic when none is named', () => {
    expect(sessionFromElsewhere({ ...state, agent: 'codex' }, 'p1')).toMatchObject({ id: 's1', projectId: 'p1', followRunId: 'r1', agent: { id: 'codex' } });
    expect(sessionFromElsewhere(state, 'p1').agent).toBeUndefined();
  });
});
