import { describe, expect, it, vi } from 'vitest';
import type { CodeSpaceMessage } from '@/lib/code-space/core';
import { createRunEventState, handleAgentEvent, type AgentEventDeps } from '../agentEvents';

/** A finished reply keeps the suggested next messages on its own message, so they survive a reload. */
function finish(followUps?: string[]) {
  const messages: CodeSpaceMessage[] = [{ id: 'm1', role: 'assistant', content: 'Done.', createdAt: 1 }];
  const updateSessionMessage = vi.fn((_sid: string, id: string, updater: (m: CodeSpaceMessage) => CodeSpaceMessage) => {
    const index = messages.findIndex((m) => m.id === id);
    messages[index] = updater(messages[index]!);
  });
  const deps = {
    sessionId: 's1', buildPlanPath: null, projectId: null,
    patchSession: vi.fn(), appendSessionMessage: vi.fn(), updateSessionMessage, markTerminal: vi.fn(), refreshGitStatus: vi.fn(),
    setPlanBuildStatus: vi.fn(),
  } as unknown as AgentEventDeps;
  const state = createRunEventState({ sessionId: 's1', updateSessionMessage }, { schedule: (f: () => void) => f(), cancel: () => undefined } as never);
  state.liveAssistantMessageId = 'm1';
  handleAgentEvent({ type: 'agent_done', summary: 'Done.', filesChanged: [], ...(followUps ? { followUps } : {}) }, deps, state);
  return messages[0]!;
}

describe('suggested next messages on a finished reply', () => {
  it('stores them on the reply message', () => {
    expect(finish(['Run the tests', 'Show the diff']).metadata?.followUps).toEqual(['Run the tests', 'Show the diff']);
  });

  it('stores nothing when the agent named none', () => {
    expect(finish().metadata?.followUps).toBeUndefined();
  });
});
