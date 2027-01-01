import { listComparisons, resumeComparisons } from '@/lib/code-space/runtime/compareRuns';
import { conversationNames, givenNames } from '@/lib/code-space/runtime/conversationList';
import { listReviewViews } from '@/lib/code-space/runtime/reviewFix';
import { listParkedToolCalls } from '@/lib/code-space/runtime/pendingToolApproval';
import { activeRunCount, maxActiveRuns } from '@/lib/code-space/runtime/runCapacity';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { listRunRecords, listSessionRunRecords, wentOn } from '@/lib/code-space/runtime/runIndex';
import { listWakes, wakeView } from '@/lib/code-space/runtime/wakes/store';
import { requestText } from '@/lib/code-space/requestText';

export const runtime = 'nodejs';

/** Everything the run board shows: runs with what each waits for, comparisons and code reviews, newest first. */
export async function GET(req?: Request) {
  // `?session=<id>` lists every run of that conversation, not only the newest runs (for `codoptic export`).
  const session = req ? new URL(req.url).searchParams.get('session')?.trim() || null : null;
  const live = new Set(listActiveRuns().map((run) => run.runId));
  // A choice a restart interrupted starts again from the saved results; it does not hold up the board.
  void resumeComparisons().catch(() => undefined);
  const [runs, comparisons, reviews, wakes, titles] = await Promise.all([session ? listSessionRunRecords(session, (id) => live.has(id)) : listRunRecords((id) => live.has(id)), listComparisons(), listReviewViews(), listWakes(), givenNames()]);
  const waits = new Map(wakes.map((wake) => [wake.sessionId, wakeView(wake)]));
  const carriedOn = wentOn(runs);
  const names = conversationNames(runs, titles);
  return Response.json({
    runs: runs.map(({ pid: _pid, version: _version, request: _request, ...run }) => ({
      ...run,
      // The conversation's name; the run's own title (its request's first line) stays as the second line.
      name: names.get(run.sessionId) ?? run.title,
      live: live.has(run.runId),
      wentOn: carriedOn.has(run.runId),
      wake: run.state === 'asleep' && !carriedOn.has(run.runId) ? waits.get(run.sessionId) : undefined,
      approvals: live.has(run.runId)
        ? listParkedToolCalls(run.runId).map((call) => ({ id: call.toolCallId, tool: call.name, input: requestText(call.input).slice(0, 4_000), forRun: call.grant ? 'site' : call.everyTime ? 'no' : 'action', atMac: Boolean(call.setup) }))
        : [],
    })),
    comparisons: comparisons.map(({ pid: _pid, ...item }) => item),
    reviews: reviews.map(({ pid: _pid, ...item }) => item),
    slots: { used: activeRunCount(), limit: Number.isFinite(maxActiveRuns()) ? maxActiveRuns() : null },
  });
}
