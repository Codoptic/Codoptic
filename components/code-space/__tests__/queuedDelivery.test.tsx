import { describe, expect, it } from 'vitest';
import { createSession } from '../workspace/helpers';
import { handleAgentEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

type Event = Parameters<typeof handleAgentEvent>[0];
const steering = (payload: unknown) => ({ type: 'structured_event', event: { type: 'user.steering', runId: 'r1', payload } }) as unknown as Event;

function envWithQueue() {
  const session = { ...createSession('p1'), queuedMessages: [{ id: 'm1', text: 'one' }, { id: 'm2', text: 'two' }, { id: 'm3', text: 'three' }] };
  const env = makeEnv({ session });
  return { env, send: (event: Event) => handleAgentEvent(event, env.deps, env.state) };
}

describe('queued messages follow what the run has read', () => {
  it('drops the messages the run delivered to the agent, and keeps the rest in order', () => {
    const { env, send } = envWithQueue();
    send(steering({ messages: [{ id: 'm1', text: 'one', mode: 'queue' }, { id: 'm3', text: 'three', mode: 'queue' }] }));
    expect(env.getSession().queuedMessages).toEqual([{ id: 'm2', text: 'two' }]);
  });

  it('ignores the echo the server sends when it queues a message (it names one id, not a delivery)', () => {
    const { env, send } = envWithQueue();
    send(steering({ id: 'm1', text: 'one', mode: 'queue' }));
    expect(env.getSession().queuedMessages).toHaveLength(3);
  });

  it('clears the list when the run ends', () => {
    const { env, send } = envWithQueue();
    send({ type: 'agent_done', summary: 'done', filesChanged: [] });
    expect(env.getSession().queuedMessages).toBeUndefined();
  });

  it('keeps the list through ordinary tool events', () => {
    const { env, send } = envWithQueue();
    send({ type: 'tool_start', toolCallId: 'c1', tool: 'read_file', input: { path: 'a.ts' } });
    expect(env.getSession().queuedMessages).toHaveLength(3);
  });
});
