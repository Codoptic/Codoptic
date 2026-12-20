import { describe, expect, it } from 'vitest';
import { handleAgentEvent } from '../workspace/agentEvents';
import { describeRunStatus } from '../workspace/runStatus';
import { makeEnv } from './support/runStreamEnv';

const waiting = {
  type: 'structured_event',
  event: { type: 'run.waiting_for_slot', runId: 'r1', payload: { toolCallId: 'c1', tool: 'run_command', waiting: 2 } },
} as unknown as Parameters<typeof handleAgentEvent>[0];

describe('a run waiting for a free slot after an approval', () => {
  it('is marked while it waits, and cleared when the tool runs or the run ends', () => {
    const env = makeEnv();
    const send = (event: Parameters<typeof handleAgentEvent>[0]) => handleAgentEvent(event, env.deps, env.state);
    expect(env.getSession().waitingForSlot).toBeFalsy();
    send(waiting);
    expect(env.getSession().waitingForSlot).toBe(true);
    // Other runtime events that can arrive in between do not clear it.
    send({ type: 'structured_event', event: { type: 'tool.approved', runId: 'r1', payload: { toolCallId: 'c1' } } } as unknown as Parameters<typeof handleAgentEvent>[0]);
    expect(env.getSession().waitingForSlot).toBe(true);
    send({ type: 'tool_start', toolCallId: 'c1', tool: 'run_command', input: { command: 'npm test' } });
    expect(env.getSession().waitingForSlot).toBeFalsy();
    send(waiting);
    expect(env.getSession().waitingForSlot).toBe(true);
    send({ type: 'agent_done', summary: 'done', filesChanged: [] });
    expect(env.getSession().waitingForSlot).toBeFalsy();
  });

  it('is announced to a screen reader as waiting, not as working', () => {
    expect(describeRunStatus({ isRunning: true, waitingForSlot: true })).toMatch(/waiting for a free run slot/i);
    expect(describeRunStatus({ isRunning: true })).toBe('Agent is working.');
    expect(describeRunStatus({ isRunning: true, waitingForSlot: true, reconnecting: { attempt: 1, max: 5 } })).toMatch(/Reconnecting/);
  });
});
