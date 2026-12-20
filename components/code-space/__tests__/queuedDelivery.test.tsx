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

  it('does not add a queued message it already holds when the server echoes it', () => {
    const { env, send } = envWithQueue();
    send(steering({ id: 'm1', text: 'one', mode: 'queue' }));
    expect(env.getSession().queuedMessages).toHaveLength(3);
  });

  it('rebuilds the list from the replay after a reload: echo, edit, removal and delivery in order (QA2 leftover)', () => {
    const env = makeEnv({ session: createSession('p1') });
    const send = (event: Event) => handleAgentEvent(event, env.deps, env.state);
    const kind = (type: string, payload: unknown) => ({ type: 'structured_event', event: { type, runId: 'r1', payload } }) as unknown as Event;
    send(steering({ id: 'a', text: 'first', mode: 'queue' }));
    send(steering({ id: 'b', text: 'second', mode: 'queue' }));
    send(steering({ id: 'c', text: 'third', mode: 'queue' }));
    send(steering({ id: 'x', text: 'stop now', mode: 'interrupt' })); // an interrupt is not a queued message
    send(kind('user.steering.edited', { id: 'b', text: 'second, reworded' }));
    send(kind('user.steering.removed', { id: 'c' }));
    expect(env.getSession().queuedMessages).toEqual([{ id: 'a', text: 'first' }, { id: 'b', text: 'second, reworded' }]);
    send(steering({ messages: [{ id: 'a', text: 'first', mode: 'queue' }] }));
    expect(env.getSession().queuedMessages).toEqual([{ id: 'b', text: 'second, reworded' }]);
    send(steering({ messages: [{ id: 'b', text: 'second, reworded', mode: 'queue' }] }));
    expect(env.getSession().queuedMessages).toBeUndefined();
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
