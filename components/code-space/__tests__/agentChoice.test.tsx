import { describe, expect, it } from 'vitest';
import { agentRequestField } from '../agentChoice';

describe('agentRequestField', () => {
  const codex = { id: 'codex' as const, model: 'gpt-a', effort: 'high' as const };

  it('sends the conversation’s agent in Code mode', () => {
    expect(agentRequestField('code', codex)).toEqual({ agent: codex });
  });

  it('sends no agent in Ask and Plan mode, so Codoptic answers', () => {
    expect(agentRequestField('ask', codex)).toEqual({});
    expect(agentRequestField('plan', codex)).toEqual({});
  });

  it('sends nothing when Codoptic’s own agent is chosen', () => {
    expect(agentRequestField('code', undefined)).toEqual({});
  });
});
