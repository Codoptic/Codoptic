import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from './agentRuntime';
import { closeRunTime, goalTimeLeft, listGoals, updateGoal, type GoalRecord } from './goalStore';
import { trackRun, untrackRun } from './runClients';

/** Restarts in a row that never completed a turn before a goal is left for the person: whatever stops it is not chance. */
export const MAX_RESTARTS_WITHOUT_PROGRESS = 3;

const RESUME_MESSAGE =
  'The server stopped part-way through and has started again. Carry on with the goal from where you were. Commands that were running have ended, and a file you were writing may be incomplete: check what is on disk before you go on.';

/**
 * Starts the goals a stopped server left unfinished. Each runs again in its own conversation, with no page needed; the
 * page finds the new run through the goal's record. Returns the sessions it started.
 */
export async function resumeGoals(startedBefore: number, run: (goal: GoalRecord) => Promise<void> = runGoalAgain): Promise<string[]> {
  const started: string[] = [];
  for (const goal of await listGoals()) {
    if (goal.status !== 'active' || goal.updatedAt >= startedBefore) continue;
    const next = await updateGoal(goal.sessionId, (record) => {
      // The last mark is the last time it was known to be working; the time the server was down is not counted.
      closeRunTime(record, record.updatedAt);
      record.restartsWithoutProgress += 1;
      if (goalTimeLeft(record) <= 0) {
        record.status = 'out_of_time';
        record.note = 'The time you allowed is used up. What was done is kept; set the goal again to go on.';
      } else if (record.restartsWithoutProgress > MAX_RESTARTS_WITHOUT_PROGRESS) {
        record.status = 'waiting';
        record.note = `The server stopped ${record.restartsWithoutProgress} times in a row before the run got anywhere, so it was not started again. Send a message to go on.`;
      }
    });
    if (next?.status !== 'active') continue;
    started.push(goal.sessionId);
    void run(next).catch((error: unknown) => {
      console.error('[goal] could not start again', error instanceof Error ? error.message : error);
      void updateGoal(goal.sessionId, (record) => {
        if (record.status !== 'active') return;
        record.status = 'waiting';
        record.note = 'The run could not be started again after the server stopped. Send a message to go on.';
      }).catch(() => undefined);
    });
  }
  return started;
}

async function runGoalAgain(goal: GoalRecord): Promise<void> {
  let runId: string | null = null;
  let refused: string | null = null;
  const emit = (event: AgentSSEEvent) => {
    if (!runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
      runId = event.event.runId;
      trackRun(runId, { projectName: goal.request.projectName, headless: false });
    } else if (!runId && event.type === 'agent_error') refused = event.message;
  };
  try {
    await new AgentRuntime().run(
      { ...goal.request, goal: undefined, apiKey: '', messages: [...goal.request.messages, { role: 'user', content: RESUME_MESSAGE }] },
      emit,
      AbortSignal.timeout(Math.max(1_000, goalTimeLeft(goal))),
      { resumeGoal: true },
    );
  } finally {
    if (runId) untrackRun(runId);
  }
  if (!runId) throw new Error(refused ?? 'the run did not start');
}
