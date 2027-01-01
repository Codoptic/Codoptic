import { goalTimeLeft, loadGoal, type GoalRecord } from './goalStore';

/** How often a goal's time limit is read again while the run goes on (W1 review 2). */
export const GOAL_LIMIT_LOOK_MS = 60_000;
const LONGEST_MS = 24 * 24 * 60 * 60_000;

/**
 * The run's time limit, which follows the goal's record. The timer does not end the run at the time it was set: when it fires, the
 * time left is read again and the run goes on while some is left, so an outage (whose time the goal does not count) does not end it
 * early. A run with no goal keeps its plain deadline.
 */
export function goalTimeSignal(
  sessionId: string,
  initialMs: number,
  read: (sessionId: string) => Promise<GoalRecord | null> = loadGoal,
  now: () => number = Date.now,
): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const deadline = now() + Math.max(0, initialMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const arm = (ms: number) => {
    timer = setTimeout(() => void look(), Math.min(Math.max(0, ms), LONGEST_MS));
    timer.unref?.();
  };
  const end = (message: string) => {
    done = true;
    controller.abort(new DOMException(message, 'TimeoutError'));
  };
  const look = async (): Promise<void> => {
    if (done) return;
    const goal = await read(sessionId).catch(() => null);
    if (done) return;
    if (goal?.kind === 'goal') {
      // Not running now (waiting, asleep, met): the run is ending, so there is no limit left to follow.
      if (goal.status !== 'active') {
        done = true;
        return;
      }
      const left = goalTimeLeft(goal, now());
      if (left > 0) return arm(Math.min(left, GOAL_LIMIT_LOOK_MS));
      return end('The time you allowed is used up.');
    }
    // No goal: the plain deadline, read once.
    const left = deadline - now();
    if (left > 0) return arm(left);
    return end('The time limit was reached.');
  };
  arm(Math.min(Math.max(0, initialMs), GOAL_LIMIT_LOOK_MS));
  return {
    signal: controller.signal,
    cancel: () => {
      done = true;
      if (timer) clearTimeout(timer);
    },
  };
}
