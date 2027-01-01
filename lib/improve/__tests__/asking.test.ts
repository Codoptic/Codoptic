import { describe, expect, it } from 'vitest';
import { askingNeedItem, roundAskingFor } from '../asking';
import { improveViewOf } from '../view';
import type { ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import type { LoopState } from '../state';

// V2_J point 0 (b): while a round waits for an answer, the goal shows it, and Needs you lists the goal once.

const call = (runId: string): ParkedToolCall => ({ toolCallId: `call:${runId}`, runId, name: 'shell', input: { command: 'cd /tmp/elsewhere' }, cwd: '/p', createdAt: 1 });
const runs = [
  { runId: 'run:round-3', improveGoal: 'goal-a' },
  { runId: 'run:own', improveGoal: undefined },
  { runId: 'run:other-goal', improveGoal: 'goal-b' },
];

describe('a round that waits for a person (V2_J point 0)', () => {
  it('is found for its own goal only, and its approval is the one the card shows', () => {
    const asking = roundAskingFor('goal-a', runs, (runId) => (runId === 'run:round-3' ? [call(runId)] : []));
    expect(asking?.toolCallId).toBe('call:run:round-3');
    expect(asking?.tool).toBe('shell');
    expect(asking?.target).toContain('cd /tmp/elsewhere');
    expect(roundAskingFor('goal-a', runs, () => [])).toBeNull();
    expect(roundAskingFor('goal-a', [{ runId: 'run:own' }], (runId) => [call(runId)])).toBeNull();
  });

  it('turns the card into "Waiting for you" while it waits, and back once answered', () => {
    const state = { version: 1, settings: { direction: 'lower' }, status: 'running', start: { commit: 'c', runs: [5], median: 5 }, best: { commit: 'c', branch: '', runs: [5], median: 5 }, rounds: [], ruledOut: [], running: { round: 3, dir: 'x', idea: 'cache', startedAt: 1 }, note: '', usedMs: 0 } as unknown as LoopState;
    const goal = { status: 'active', maxMs: 0, usedMs: 0 };
    const asking = roundAskingFor('goal-a', runs, (runId) => (runId === 'run:round-3' ? [call(runId)] : []));
    const waiting = improveViewOf(state, goal, asking);
    expect(waiting.state).toBe('asking');
    expect(waiting.label).toBe('Waiting for you');
    expect(waiting.asking?.toolCallId).toBe('call:run:round-3');
    expect(improveViewOf(state, goal, null).state).toBe('running');
  });

  it('is one Needs you item for the goal, and none once the question is answered', () => {
    const asking = roundAskingFor('goal-a', runs, (runId) => (runId === 'run:round-3' ? [call(runId)] : []));
    const item = askingNeedItem({ sessionId: 'goal-a', condition: 'Make the bench faster.', projectRoot: '/p/fair', runId: 'run:round-3' }, asking);
    expect(item).toMatchObject({ id: 'goal:goal-a', group: 'waiting', kind: 'goal_waiting', sessionId: 'goal-a', href: '/code?session=goal-a' });
    expect(item?.what).toContain('Make the bench faster');
    expect(askingNeedItem({ sessionId: 'goal-a', condition: 'Make the bench faster.', projectRoot: '/p/fair' }, null)).toBeNull();
  });
});
