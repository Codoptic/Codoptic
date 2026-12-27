import { describe, expect, it } from 'vitest';
import type { MissionView } from '../../runtime/goalStore';
import { closedLine, newestRounds, orderedPoints, pointCounts } from '../missionFacts';

const mission = (over: Partial<MissionView> = {}): MissionView => ({
  file: '.codoptic/missions/2026-12-27-export.md',
  doneWhen: [
    { text: 'Export works', state: 'shown' },
    { text: 'Tests pass', state: 'open' },
    { text: 'Docs updated', state: 'waiting' },
    { text: 'Old thing kept', state: 'shown' },
  ],
  checks: [],
  items: [],
  outOfScope: [],
  rounds: [],
  roundCount: 0,
  ...over,
});

describe('mission facts', () => {
  it('counts the points shown of all', () => {
    expect(pointCounts(mission())).toEqual({ shown: 2, total: 4 });
  });

  it('puts the points not yet shown first, then the ones not checked yet, then the shown ones, keeping their numbers', () => {
    expect(orderedPoints(mission()).map((point) => `${point.number}:${point.state}`)).toEqual(['2:open', '3:waiting', '1:shown', '4:shown']);
  });

  it('gives the newest round first', () => {
    const rounds = [1, 2, 3].map((n) => ({ n, at: n, ms: 1000, shown: 0, of: 4, failed: [], files: 0, note: '' }));
    expect(newestRounds(mission({ rounds })).map((round) => round.n)).toEqual([3, 2, 1]);
  });

  it('says what the closed line holds, and that no round has run yet', () => {
    expect(closedLine(mission(), '5 min', 'Working towards the goal')).toBe('2 of 4 points shown · no round yet · 5 min worked · Working towards the goal');
    expect(closedLine(mission({ roundCount: 12 }), '2 h', 'Stuck')).toContain('round 12');
  });
});
