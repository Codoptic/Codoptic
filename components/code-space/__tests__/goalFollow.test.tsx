import { describe, expect, it, vi } from 'vitest';
import { fetchGoal } from '@/lib/code-space/client/runRequests';
import { emptyRunInfo } from '@/lib/code-space/runInfo';
import { createSession } from '../workspace/helpers';
import { latestRunId, selectLostGoalSessions, selectReattachCandidates } from '../workspace/reattach';

// After a server restart a goal goes on under a run the page did not start.

const goal = { condition: 'c', status: 'active' as const, maxMs: 1, usedMs: 0, checkCount: 0 };
const lost = { ...createSession('p1'), status: 'interrupted' as const, runInfo: { ...emptyRunInfo(0, 'old'), goal }, messages: [{ id: 'm', role: 'user' as const, content: '/goal c', createdAt: 0, metadata: { runId: 'old' } }] };

describe('following a goal after a restart', () => {
  it('looks only at sessions whose run was lost while the goal was active', () => {
    expect(selectLostGoalSessions([lost])).toEqual([lost]);
    expect(selectLostGoalSessions([{ ...lost, status: 'cancelled' }, { ...lost, archived: true }, { ...lost, runInfo: { ...lost.runInfo, goal: { ...goal, status: 'met' as never } } }])).toEqual([]);
  });

  it('follows the new run from its first event, not the old one the message names', () => {
    const followed = { ...lost, status: 'running' as const, followRunId: 'new', runCursor: { runId: 'new', sequence: 0 } };
    expect(latestRunId(lost)).toBe('old');
    expect(selectReattachCandidates([followed], new Set())).toMatchObject([{ runId: 'new', lastEventId: '0' }]);
  });

  it('treats a server that is still down as no answer yet', async () => {
    expect(await fetchGoal('s', vi.fn(async () => { throw new TypeError('fetch failed'); }))).toBeNull();
    expect(await fetchGoal('s', vi.fn(async () => new Response('', { status: 502 })))).toBeNull();
    expect(await fetchGoal('s', vi.fn(async () => Response.json({ goal })))).toEqual(goal);
  });
});
