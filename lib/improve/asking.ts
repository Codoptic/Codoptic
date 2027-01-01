/**
 * A round of an improve goal that waits for the person (V2_J point 0). Nobody answers a round's run, so its question is shown on the
 * goal: the card says "Waiting for you" with the same Approve and Decline the chat uses, and Needs you lists the goal once.
 * Pure: the route and Needs you read the run records and the parked calls, and pass them in.
 */
import { reduceToolApprovals, type PendingToolApproval } from '@/lib/code-space/toolApprovals';
import type { ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import type { NeedItem } from '@/lib/needsYou/types';

export interface RoundRunRef {
  runId: string;
  improveGoal?: string;
}

/** The first approval a round of this goal is waiting on, as the chat's card shows it; null when no round of it waits. */
export function roundAskingFor(
  goalSessionId: string,
  runs: readonly RoundRunRef[],
  parkedFor: (runId: string) => readonly ParkedToolCall[],
): PendingToolApproval | null {
  for (const run of runs) {
    if (run.improveGoal !== goalSessionId) continue;
    const call = parkedFor(run.runId)[0];
    if (!call) continue;
    const [approval] = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: call.runId,
      payload: {
        toolCallId: call.toolCallId,
        tool: call.name,
        reason: 'This action needs your approval.',
        input: call.input,
        cwd: call.cwd,
        expiresAt: call.expiresAt,
        everyTime: call.everyTime,
        site: call.grant,
        setup: call.setup,
        yours: call.yours,
        suggestedRule: call.suggestedRule,
      },
    });
    if (approval) return approval;
  }
  return null;
}

/** The goal's one Needs you row while a round waits for the person; null otherwise. */
export function askingNeedItem(goal: { sessionId: string; condition: string; projectRoot: string; runId?: string }, asking: PendingToolApproval | null): NeedItem | null {
  if (!asking) return null;
  const folder = goal.projectRoot.split('/').filter(Boolean).pop() || 'Codoptic';
  const condition = goal.condition.trim().replace(/[.:\s]+$/, '');
  const what = asking.target.length > 120 ? `${asking.target.slice(0, 119)}…` : asking.target;
  return {
    id: `goal:${goal.sessionId}`,
    group: 'waiting',
    kind: 'goal_waiting',
    who: `Goal in ${folder}`,
    what: `${condition}: one step needs your answer: ${what}`,
    since: asking.requestedAt,
    at: asking.requestedAt,
    href: `/code?session=${encodeURIComponent(goal.sessionId)}`,
    runId: goal.runId,
    sessionId: goal.sessionId,
    dismissable: false,
  };
}
