import { getEventStore } from './eventStore';
import { listRunRecords } from './runIndex';
import { isRunLive } from './runMessages';
import { continueSession, latestContinuation, type ContinueResult } from './sessionContinuation';
import { enqueueSteer } from './steerQueue';

/**
 * The person's next words for a conversation that has already had a run: a working run reads them at its next step, and an
 * ended one carries on with everything said so far. Null when the conversation has had no run, so a new one can start.
 */
export async function followSession(sessionId: string, words: string): Promise<ContinueResult | null> {
  const run = (await listRunRecords(isRunLive)).find((item) => item.sessionId === sessionId);
  const last = await latestContinuation(sessionId);
  if (!run && !last) return null;
  if (run && isRunLive(run.runId)) {
    try {
      const message = enqueueSteer(run.runId, words, 'queue');
      await getEventStore().emit({ type: 'user.steering', runId: run.runId, payload: message });
      return { ok: true, runId: run.runId };
    } catch (error) {
      return { ok: false, reason: 'not_started', message: (error as Error).message };
    }
  }
  if (!last) return { ok: false, reason: 'gone', message: 'That conversation cannot be carried on from here. Open it in Code Space, or start a new one.' };
  return continueSession(sessionId, last, words);
}
