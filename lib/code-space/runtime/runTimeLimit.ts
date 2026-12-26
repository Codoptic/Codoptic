import type { AgentRuntimeRequest } from './agentRuntime';
import { goalFromRequest, goalTimeLeft, loadGoal } from './goalStore';

/** Upper bound on one run's wall-clock time (CODE_SPACE_MAX_RUN_MS). Unset, it is long enough never to end work that is still going: the person decided a run ends when the work is done. */
export function maxRunMs(): number {
  const value = Number(process.env.CODE_SPACE_MAX_RUN_MS);
  return Number.isFinite(value) && value >= 60_000 ? value : 90 * 24 * 60 * 60 * 1000;
}

/** How long this run may work: the goal's time when it sets one or continues one, else the server's limit. */
export async function runTimeMs(request: AgentRuntimeRequest): Promise<number> {
  const asked = goalFromRequest(request);
  if (asked) return asked.maxMs;
  const goal = request.mode === 'code' ? await loadGoal(request.sessionId) : null;
  return goal?.status === 'waiting' || goal?.status === 'asleep' ? Math.max(maxRunMs(), goalTimeLeft(goal)) : maxRunMs();
}
