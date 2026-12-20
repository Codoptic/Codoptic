// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AgentEventType } from '../events';
import { clearSteerQueue, enqueueSteer, reportUndeliveredSteerBeforeEnd } from '../steerQueue';

// A steer sent while validation ran was reported as undelivered only after run.completed, when the page no longer handled the
// run's stream, so the person never learned it was dropped. The report now comes just before the end event.

function recorder(runId: string) {
  const seen: Array<{ type: AgentEventType; payload: unknown }> = [];
  const emit = reportUndeliveredSteerBeforeEnd(runId, async (type, payload) => {
    seen.push({ type, payload });
  });
  return { seen, emit };
}

describe('a message no step read', () => {
  it('is reported just before the run ends, then not again', async () => {
    const { seen, emit } = recorder('run:u1');
    enqueueSteer('run:u1', 'add a comment above subtract');
    await emit('plan.updated', { phase: 'validating' });
    await emit('run.completed', { status: 'verified' });
    await emit('run.completed', { status: 'verified' });
    expect(seen.map((e) => e.type)).toEqual(['plan.updated', 'user.steering.undelivered', 'run.completed', 'run.completed']);
    expect(seen[1]?.payload).toEqual({ messages: ['add a comment above subtract'] });
    clearSteerQueue('run:u1');
  });

  for (const end of ['run.failed', 'run.cancelled'] as const) {
    it(`is reported before ${end} too`, async () => {
      const { seen, emit } = recorder(`run:${end}`);
      enqueueSteer(`run:${end}`, 'stop after this');
      await emit(end, {});
      expect(seen.map((e) => e.type)).toEqual(['user.steering.undelivered', end]);
      clearSteerQueue(`run:${end}`);
    });
  }

  it('adds nothing when every message was read', async () => {
    const { seen, emit } = recorder('run:u2');
    await emit('run.completed', { status: 'verified' });
    expect(seen.map((e) => e.type)).toEqual(['run.completed']);
  });
});
