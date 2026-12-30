/**
 * Three failures in a row turn an agent's schedule off (the routine's own rule). This also pauses the agent and keeps the
 * reason, so the card says why it stopped and nothing is started again by hand without a look.
 */
import { listTics, setTicAgent } from '../store';
import { routineIdsOf } from './agentRoutine';

export async function pauseAgentForFailures(ticId: string, routineId: string, reason: string): Promise<boolean> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent || !routineIdsOf(tic.agent).includes(routineId)) return false;
  await setTicAgent(ticId, { ...tic.agent, paused: true, pausedReason: `Paused after 3 failures in a row. Last reason: ${reason}` });
  return true;
}

/** Pauses an agent with a plain reason the card shows, such as an unreadable record. Nothing starts until it is resumed. */
export async function setAgentPausedWith(ticId: string, reason: string): Promise<void> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return;
  await setTicAgent(ticId, { ...tic.agent, paused: true, pausedReason: reason });
}
