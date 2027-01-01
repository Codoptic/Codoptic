import { describe, expect, it } from 'vitest';
import { transientTurnWait } from '../codeAgentLoop';
import { approvalIsLimited, runIsUnattended, unattendedWaitCeilingMs } from '../unattendedRun';
import type { GoalRecord } from '../goalStore';

const HOUR = 60 * 60_000;

function goalWithTime(maxMs: number, usedMs: number, now: number): GoalRecord {
  return {
    version: 1, kind: 'goal', sessionId: 's', projectRoot: '/p', condition: 'c', status: 'active', createdAt: now, updatedAt: now,
    maxMs, usedMs, checks: [], checkCount: 0, restartsWithoutProgress: 0, request: {} as GoalRecord['request'],
  };
}

describe('unattended runs', () => {
  it('are a goal, or a run the scheduler started, and nothing else', () => {
    expect(runIsUnattended({ goal: false })).toBe(false);
    expect(runIsUnattended({ goal: false, unattended: true })).toBe(true);
    expect(runIsUnattended({ goal: true })).toBe(true);
  });

  it('decline an unanswered question after the limit when they are a goal, a scheduled run or one round of an improve goal (V2_J point 0a)', () => {
    expect(approvalIsLimited({ goal: false })).toBe(false);
    expect(approvalIsLimited({ goal: false, unattended: true })).toBe(true);
    expect(approvalIsLimited({ goal: true })).toBe(true);
    expect(approvalIsLimited({ goal: false, improveRound: true })).toBe(true);
  });

  it('keep a stated provider wait up to the time the run has left', () => {
    const now = 1_000_000;
    expect(unattendedWaitCeilingMs({ goal: undefined }, now)).toBeUndefined();
    expect(unattendedWaitCeilingMs({ goal: undefined, unattended: true }, now)).toBe(90 * 24 * HOUR);
    expect(unattendedWaitCeilingMs({ goal: goalWithTime(3 * HOUR, HOUR, now), unattended: true }, now)).toBe(2 * HOUR);
  });

  it('turn-level retries keep the full stated wait when a ceiling is given, and the five-minute key cap otherwise', () => {
    const limited = Object.assign(new Error('429'), { status: 429, retryAfterMs: 300_000 });
    expect(transientTurnWait(limited, 0)).toBe(300_000);
    expect(transientTurnWait(limited, 0, 2 * HOUR)).toBe(300_000);
  });
});
