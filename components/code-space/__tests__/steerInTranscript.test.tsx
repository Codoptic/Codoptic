import { describe, expect, it } from 'vitest';
import { handleAgentEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

// QA pass 3 QA-05: a steer reached the model (it acted on it) but never appeared in the transcript, so the chat showed an agent
// changing course for no visible reason. The message shows where the agent read it.

const delivered = (messages: Array<{ id: string; text: string; mode?: string; createdAt?: number }>) =>
  ({ type: 'structured_event', event: { type: 'user.steering', runId: 'run:1', payload: { messages } } }) as Parameters<typeof handleAgentEvent>[0];

describe('a steering message in the transcript', () => {
  it('appears as a user message when the agent reads it, between the turns around it', () => {
    const env = makeEnv();
    const send = (event: Parameters<typeof handleAgentEvent>[0]) => handleAgentEvent(event, env.deps, env.state);
    send({ type: 'text_delta', delta: 'Running the loop.', newMessage: true });
    send(delivered([{ id: 's1', text: 'stop the loop now', mode: 'steer', createdAt: 5 }]));
    send({ type: 'text_delta', delta: 'Stopping.', newMessage: true });
    const feed = env.getSession().messages.map((m) => `${m.role}:${m.content}`);
    expect(feed).toEqual(['assistant:Running the loop.', 'user:stop the loop now', 'assistant:Stopping.']);
  });

  it('is added once, even when the stream is replayed after a reload', () => {
    const env = makeEnv();
    const send = (event: Parameters<typeof handleAgentEvent>[0]) => handleAgentEvent(event, env.deps, env.state);
    send(delivered([{ id: 's1', text: 'stop the loop now' }]));
    send(delivered([{ id: 's1', text: 'stop the loop now' }]));
    expect(env.getSession().messages.filter((m) => m.role === 'user' && m.content === 'stop the loop now')).toHaveLength(1);
  });

  it('adds every message of one delivery, in order, and ignores an empty one', () => {
    const env = makeEnv();
    handleAgentEvent(delivered([{ id: 'a', text: 'first' }, { id: 'b', text: '   ' }, { id: 'c', text: 'second' }]), env.deps, env.state);
    expect(env.getSession().messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['first', 'second']);
  });

  it('does not add a message when the server only echoes that it queued one', () => {
    const env = makeEnv();
    handleAgentEvent({ type: 'structured_event', event: { type: 'user.steering', runId: 'run:1', payload: { id: 'q1', text: 'later', mode: 'queue' } } } as Parameters<typeof handleAgentEvent>[0], env.deps, env.state);
    expect(env.getSession().messages.filter((m) => m.role === 'user')).toHaveLength(0);
    expect(env.getSession().queuedMessages).toEqual([{ id: 'q1', text: 'later' }]);
  });

  it('says so, with the text to send again, when the run ended before the agent read a message', () => {
    const env = makeEnv();
    handleAgentEvent({ type: 'structured_event', event: { type: 'user.steering.undelivered', runId: 'run:1', payload: { messages: ['also add a test'] } } } as Parameters<typeof handleAgentEvent>[0], env.deps, env.state);
    const note = env.getSession().messages.find((m) => m.role === 'system');
    expect(note?.content).toMatch(/ended before the agent read your message/);
    expect(note?.content).toContain('> also add a test');
  });
});

