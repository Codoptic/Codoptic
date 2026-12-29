import { describe, expect, it } from 'vitest';
import { drainSteerQueue, enqueueSteer, formatSteerInjection } from '../steerQueue';

describe('steer notes: the agent reads an instruction the bubble does not show', () => {
  it('keeps the short message as the words, and gives the note to the agent beside them', () => {
    const runId = `run:note:${Date.now()}`;
    enqueueSteer(runId, 'What are you doing now?', 'queue', 'Answer in two or three plain sentences.');
    const drained = drainSteerQueue(runId);
    expect(drained[0]?.text).toBe('What are you doing now?');
    const injected = formatSteerInjection(drained);
    expect(injected).toContain('- [queue] What are you doing now?');
    expect(injected).toContain("Note for you, not the person's words: Answer in two or three plain sentences.");
  });

  it('leaves a message without a note exactly as it was', () => {
    const runId = `run:plain:${Date.now()}`;
    enqueueSteer(runId, 'Carry on', 'steer');
    expect(formatSteerInjection(drainSteerQueue(runId))).toBe('User steering (keep going unless interrupt was requested; do not restart from scratch):\n- [steer] Carry on');
  });
});
