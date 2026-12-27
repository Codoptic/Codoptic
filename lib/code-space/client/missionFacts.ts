import type { MissionView } from '../runtime/goalStore';

/** Shared by the Mac run header and the phone's goal card: the words and the order a mission is read in. */

export type PointState = MissionView['doneWhen'][number]['state'];
export type MissionPoint = MissionView['doneWhen'][number] & { number: number };

/** The points that still need a look come first (not yet shown, then not checked yet), then the shown ones. Each keeps its number. */
export function orderedPoints(mission: MissionView): MissionPoint[] {
  const rank: Record<PointState, number> = { open: 0, waiting: 1, shown: 2 };
  return mission.doneWhen
    .map((point, index) => ({ ...point, number: index + 1 }))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.number - b.number);
}

export function pointCounts(mission: MissionView): { shown: number; total: number } {
  return { shown: mission.doneWhen.filter((point) => point.state === 'shown').length, total: mission.doneWhen.length };
}

/** A short words-only state for a point, so colour is never the only sign. */
export const POINT_WORDS: Record<PointState, string> = { shown: 'Shown', open: 'Not yet', waiting: 'Not checked yet' };

export const CHECK_RESULT_WORDS: Record<NonNullable<MissionView['checks'][number]['result']> | 'none', string> = {
  passed: 'Passed', failed: 'Failed', 'failed before too': 'Failed before too', 'not run': 'Not run', none: 'Not run yet',
};

export const CHECK_BY_WORDS: Record<MissionView['checks'][number]['by'], string> = { project: 'From the project', agent: 'Added by the agent', person: 'Added by you' };

export const ITEM_WORDS: Record<MissionView['items'][number]['state'], string> = { open: 'To do', done: 'Done', dropped: 'Dropped' };

/** Rounds newest first. The view already keeps only the last few. */
export function newestRounds(mission: MissionView): MissionView['rounds'] {
  return [...mission.rounds].reverse();
}

/** The one line the closed panel shows: "3 of 24 points shown · round 12 · 2 h 5 min worked · Fixing the export". Times and words are formatted by the caller. */
export function closedLine(mission: MissionView, worked: string, doing: string): string {
  const { shown, total } = pointCounts(mission);
  const round = mission.roundCount ? `round ${mission.roundCount}` : 'no round yet';
  return `${shown} of ${total} points shown · ${round} · ${worked} worked · ${doing}`;
}
