import { listComparisons, resumeComparisons } from '@/lib/code-space/runtime/compareRuns';
import { conversationNames, givenNames } from '@/lib/code-space/runtime/conversationList';
import { listReviewViews } from '@/lib/code-space/runtime/reviewFix';
import { approvalViewsOf } from '@/lib/code-space/runtime/runApprovalViews';
import { activeRunCount, maxActiveRuns } from '@/lib/code-space/runtime/runCapacity';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { listImproveRoundRecords, listRunRecords, listSessionRunRecords, roundNumberOf, wentOn } from '@/lib/code-space/runtime/runIndex';
import { listWakes, wakeView } from '@/lib/code-space/runtime/wakes/store';

export const runtime = 'nodejs';

/** "Round 3 · Improve by number: node bench.js": the round's number and its goal's name, so the row sits under its goal. */
function roundName(title: string, goalName: string | undefined): string {
  const number = roundNumberOf(title);
  const goal = goalName ?? 'improve goal';
  return number === null ? `Round · ${goal}` : `Round ${number} · ${goal}`;
}

/** Everything the run board shows: runs with what each waits for, comparisons and code reviews, newest first. */
export async function GET(req?: Request) {
  // `?session=<id>` lists every run of that conversation, not only the newest runs (for `codoptic export`).
  const session = req ? new URL(req.url).searchParams.get('session')?.trim() || null : null;
  const live = new Set(listActiveRuns().map((run) => run.runId));
  // A choice a restart interrupted starts again from the saved results; it does not hold up the board.
  void resumeComparisons().catch(() => undefined);
  const [conversationRuns, rounds, comparisons, reviews, wakes, titles] = await Promise.all([
    session ? listSessionRunRecords(session, (id) => live.has(id)) : listRunRecords((id) => live.has(id)),
    // An improve round's run is listed under its goal, with no list of its own (V2 point 5). A conversation's own list leaves them out.
    session ? [] : listImproveRoundRecords((id) => live.has(id)),
    listComparisons(), listReviewViews(), listWakes(), givenNames(),
  ]);
  const runs = [...conversationRuns, ...rounds].sort((a, b) => b.startedAt - a.startedAt);
  const waits = new Map(wakes.map((wake) => [wake.sessionId, wakeView(wake)]));
  const carriedOn = wentOn(conversationRuns);
  const names = conversationNames(conversationRuns, titles);
  return Response.json({
    runs: runs.map(({ pid: _pid, version: _version, request: _request, ...run }) => ({
      ...run,
      // The conversation's name; the run's own title (its request's first line) stays as the second line.
      // A round reads "Round 3 · <the goal's name>", so it sits under its goal by name.
      name: run.improveGoal !== undefined ? roundName(run.title, names.get(run.improveGoal)) : names.get(run.sessionId) ?? run.title,
      round: run.improveGoal !== undefined ? roundNumberOf(run.title) ?? undefined : undefined,
      live: live.has(run.runId),
      wentOn: carriedOn.has(run.runId),
      wake: run.state === 'asleep' && !carriedOn.has(run.runId) ? waits.get(run.sessionId) : undefined,
      approvals: live.has(run.runId) ? approvalViewsOf(run.runId) : [],
    })),
    comparisons: comparisons.map(({ pid: _pid, ...item }) => item),
    reviews: reviews.map(({ pid: _pid, ...item }) => item),
    slots: { used: activeRunCount(), limit: Number.isFinite(maxActiveRuns()) ? maxActiveRuns() : null },
  });
}
