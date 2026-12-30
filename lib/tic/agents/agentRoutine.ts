/**
 * Keeps an agent's schedule in step with the agent. The schedule is an ordinary routine of the Tic (routines.json), so it
 * uses the existing scheduler, failure stop, history and pause. Saving an agent creates, updates or removes that routine;
 * pausing disables it; a private agent's routine is private, so its runs use only the model on this Mac.
 */
import { createRoutine, listRoutines, removeRoutine, setRoutineEnabled, updateRoutine } from '../routines';
import { listTics, setTicAgent } from '../store';
import type { Timing } from '@/lib/code-space/runtime/schedules/timing';
import type { TicProfile } from '../types';
import type { AgentSpec } from './agentFile';

/** Daily, weekdays and weekly starts become routine timings. A weekly start runs on Monday. */
export function timingFor(start: string): Timing | null {
  const daily = /^daily (\d{2}:\d{2})$/.exec(start);
  if (daily) return { kind: 'daily', time: daily[1] as string };
  const weekdays = /^weekdays (\d{2}:\d{2})$/.exec(start);
  if (weekdays) return { kind: 'weekdays', time: weekdays[1] as string };
  const weekly = /^weekly (\d{2}:\d{2})$/.exec(start);
  if (weekly) return { kind: 'weekly', day: 1, time: weekly[1] as string };
  return null;
}

export type AgentRecord = NonNullable<TicProfile['agent']>;

/** Saves the agent and brings its routine into line with it. Returns the saved Tic. */
export async function putAgent(ticId: string, agent: AgentSpec & { paused?: boolean }): Promise<TicProfile> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic) throw new Error('Unknown Tic.');
  const existing = tic.agent?.routineId;
  const start = agent.starts.find((item) => timingFor(item) !== null);
  const timing = start ? timingFor(start) : null;
  const title = `Agent: ${tic.name}`.slice(0, 120);
  let routineId: string | undefined;
  if (timing) {
    const present = existing ? (await listRoutines(ticId)).some((item) => item.id === existing) : false;
    if (present && existing) {
      await updateRoutine(ticId, existing, { title, instruction: agent.instructions, timing, private: agent.privateOnMac });
      routineId = existing;
    } else {
      routineId = (await createRoutine(ticId, { kind: 'routine', title, instruction: agent.instructions, timing, private: agent.privateOnMac })).id;
    }
    await setRoutineEnabled(ticId, routineId, agent.paused !== true);
  } else if (existing) {
    await removeRoutine(ticId, existing).catch(() => undefined);
  }
  return setTicAgent(ticId, { ...agent, paused: agent.paused === true, ...(routineId ? { routineId } : {}) });
}

/** Takes the agent off the Tic and removes its routine. The Tic and its chat stay. */
export async function dropAgent(ticId: string): Promise<TicProfile> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (tic?.agent?.routineId) await removeRoutine(ticId, tic.agent.routineId).catch(() => undefined);
  return setTicAgent(ticId, null);
}
