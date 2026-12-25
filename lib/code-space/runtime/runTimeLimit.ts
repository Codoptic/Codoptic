import type { AgentRuntimeRequest } from './agentRuntime';
import { goalFromRequest, goalTimeLeft, loadGoal } from './goalStore';

/** Upper bound on one run's wall-clock time (CODE_SPACE_MAX_RUN_MS, default 2h) now that a run outlives its request. */
export function maxRunMs(): number {
  const value = Number(process.env.CODE_SPACE_MAX_RUN_MS);
  return Number.isFinite(value) && value >= 60_000 ? value : 2 * 60 * 60 * 1000;
}

/** How long this run may work: the goal's time when it sets one or continues one, else the server's limit. */
export async function runTimeMs(request: AgentRuntimeRequest): Promise<number> {
  const asked = goalFromRequest(request);
  if (asked) return asked.maxMs;
  const goal = request.mode === 'code' ? await loadGoal(request.sessionId) : null;
  return goal?.status === 'waiting' ? Math.max(maxRunMs(), goalTimeLeft(goal)) : maxRunMs();
}
