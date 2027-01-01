import { DEFAULT_GOAL_HOURS, goalTimeLeft, type GoalRecord } from './goalStore';

/**
 * A run is unattended when nobody is there to answer for it: a goal, whose judge carries on alone, or a scheduled run the
 * person set going and is not watching. The scheduled run says so on its request (`unattended`), not through its session id.
 */
export function runIsUnattended(input: { goal: boolean; unattended?: boolean }): boolean {
  return input.goal || input.unattended === true;
}

/**
 * The longest a provider's stated Retry-After is waited for in an unattended run: the time the run has left, or a day for a
 * run with no time limit. Undefined for an attended run, which keeps the shorter caps.
 */
export function unattendedWaitCeilingMs(input: { goal: GoalRecord | undefined; unattended?: boolean }, now = Date.now()): number | undefined {
  if (!runIsUnattended({ goal: input.goal !== undefined, unattended: input.unattended })) return undefined;
  return input.goal ? Math.max(0, goalTimeLeft(input.goal, now)) : DEFAULT_GOAL_HOURS * 60 * 60_000;
}

/**
 * A question nobody answers is declined after the goal limit (pendingToolApproval.ts) when the run is unattended, or when it is one
 * round of an improve goal: a round has no goal record of its own, but nobody answers it either (V2_J point 0a).
 */
export function approvalIsLimited(input: { goal: boolean; unattended?: boolean; improveRound?: boolean }): boolean {
  return runIsUnattended(input) || input.improveRound === true;
}
