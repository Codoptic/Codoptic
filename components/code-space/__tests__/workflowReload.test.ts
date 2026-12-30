import { describe, expect, it } from 'vitest';
import { buildAgentTimeline } from '../agentTimeline';
import { handleAgentEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

// A saved workflow's card is rebuilt from the stored events: the live stream and a replay after a reload go through the same
// reducer, and the card the person sees must be the same.

type Event = Parameters<typeof handleAgentEvent>[0];
const run = 'wf-reload-1';
const wf = (type: string, payload: Record<string, unknown>, id: string, at: number): Event =>
  ({ type: 'structured_event', event: { id, type, runId: 'run:1', payload: { workflowRunId: run, workflow: 'research-question', ...payload }, createdAt: at } }) as unknown as Event;

const stored: Event[] = [
  wf('workflow.started', { steps: [{ id: 'gather' }, { id: 'write-up' }, { id: 'check-claims' }] }, 'e1', 1000),
  wf('workflow.step', { node: 'gather', step: 'gather', state: 'done', at: 1100 }, 'e2', 1100),
  wf('workflow.step', { node: 'write-up', step: 'write-up', state: 'failed', detail: 'The model stopped mid-answer. Try again.', at: 1200 }, 'e3', 1200),
  wf('workflow.finished', { status: 'failed', merged: [], held: [], summary: 'failed' }, 'e4', 1300),
];

function cardOf(events: Event[]) {
  const env = makeEnv();
  for (const event of events) handleAgentEvent(event, env.deps, env.state);
  const session = env.getSession();
  return buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] }).filter((item) => item.kind === 'workflow_run');
}

describe('the workflow card after a reload', () => {
  it('rebuilds the same card from the stored events, even when the stream is replayed', () => {
    const live = cardOf(stored);
    const reloaded = cardOf([...stored, ...stored]);
    expect(live).toHaveLength(1);
    expect(reloaded).toEqual(live);
    const run0 = (live[0] as { run: { status: string; steps: Array<{ id: string; state: string }>; failure?: { step: string; reason: string } } }).run;
    expect(run0.status).toBe('failed');
    expect(run0.steps.map((s) => [s.id, s.state])).toEqual([['gather', 'done'], ['write-up', 'failed'], ['check-claims', 'pending']]);
    expect(run0.failure).toEqual({ step: 'write-up', reason: 'The model stopped mid-answer.' });
  });
});
