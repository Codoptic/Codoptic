import { describe, expect, it } from 'vitest';
import { handleAgentEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

describe('live narration in the chat', () => {
  it('shows each model turn as its own message, in order with the tool calls', () => {
    const env = makeEnv();
    const send = (event: Parameters<typeof handleAgentEvent>[0]) => handleAgentEvent(event, env.deps, env.state);
    send({ type: 'text_delta', delta: 'Reading the ', newMessage: true });
    send({ type: 'text_delta', delta: 'config.' });
    send({ type: 'tool_start', toolCallId: 'c1', tool: 'read_file', input: { path: 'a.ts' } });
    send({ type: 'text_delta', delta: 'Fixed it.', newMessage: true });
    send({ type: 'agent_done', summary: 'Fixed it.', filesChanged: [] });
    env.state.finish();
    const feed = env.getSession().messages.map((m) => `${m.role}:${m.content}`);
    expect(feed).toEqual(['assistant:Reading the config.', 'tool:Started read_file: {\n "path": "a.ts"\n}', 'assistant:Fixed it.']);
  });

  it('names the conversation when session_rename finishes', () => {
    const env = makeEnv();
    handleAgentEvent({ type: 'tool_start', toolCallId: 'r1', tool: 'session_rename', input: { title: 'Login work' } }, env.deps, env.state);
    handleAgentEvent({ type: 'tool_result', toolCallId: 'r1', tool: 'session_rename', output: 'Named this conversation: Login work', durationMs: 4 }, env.deps, env.state);
    expect(env.getSession().title).toBe('Login work');
  });
});
