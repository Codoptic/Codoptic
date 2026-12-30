/**
 * Keeps an agent's schedule in step with the agent. Each start becomes an ordinary routine of the Tic (routines.json), so
 * the existing scheduler, failure stop, history and pause all apply. Saving creates, updates or removes those routines;
 * pausing disables them; a private agent's routines are private, so their runs use only the model on this Mac.
 */
import { createRoutine, listRoutines, removeRoutine, setRoutineEnabled, updateRoutine } from '../routines';
import { listTics, setTicAgent } from '../store';
import { MIN_EVERY_MINUTES, TimingSchema, type Timing } from '@/lib/code-space/runtime/schedules/timing';
import type { TicProfile } from '../types';
import type { AgentSpec } from './agentFile';

const DAY_NUMBER: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAYS = '(?:mon|tue|wed|thu|fri|sat|sun)(?:,(?:mon|tue|wed|thu|fri|sat|sun))*';

/**
 * The routine timings one start means. "weekly mon,wed 09:00" is two timings; "weekly 09:00" is Monday, as before.
 * "every 4 hours" and "once 2027-01-15T09:00" map to the scheduler's own kinds. A start it cannot read gives none.
 */
export function timingsFor(start: string): Timing[] {
  const daily = /^daily (\d{2}:\d{2})$/.exec(start);
  if (daily) return [{ kind: 'daily', time: daily[1] as string }];
  const weekdays = /^weekdays (\d{2}:\d{2})$/.exec(start);
  if (weekdays) return [{ kind: 'weekdays', time: weekdays[1] as string }];
  const weekly = new RegExp(`^weekly (?:(${DAYS}) )?(\\d{2}:\\d{2})$`).exec(start);
  if (weekly) {
    const days = weekly[1] ? weekly[1].split(',').map((day) => DAY_NUMBER[day] as number) : [1];
    return days.map((day) => ({ kind: 'weekly', day, time: weekly[2] as string }));
  }
  const every = /^every (\d{1,3}) hours?$/.exec(start);
  if (every) return [{ kind: 'every', minutes: Number(every[1]) * 60 }];
  const minutes = /^every (\d{1,4}) minutes?$/.exec(start);
  if (minutes) return [{ kind: 'every', minutes: Math.max(MIN_EVERY_MINUTES, Number(minutes[1])) }];
  const once = /^once (\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/.exec(start);
  if (once) return [{ kind: 'once', at: once[1] as string }];
  return [];
}

/** The first timing a start means, or null. Kept for callers that need one. */
export function timingFor(start: string): Timing | null {
  return timingsFor(start)[0] ?? null;
}

export type AgentRecord = NonNullable<TicProfile['agent']>;

/** The routines an agent owns, from its list and from the single id earlier versions kept. */
export function routineIdsOf(agent: AgentRecord | undefined): string[] {
  if (!agent) return [];
  return agent.routineIds ?? (agent.routineId ? [agent.routineId] : []);
}

/** Saves the agent and brings its routines into line with it. Returns the saved Tic. */
export async function putAgent(ticId: string, agent: AgentSpec & { paused?: boolean }): Promise<TicProfile> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic) throw new Error('Unknown Tic.');
  const title = `Agent: ${tic.name}`.slice(0, 120);
  const seen = new Set<string>();
  const timings = agent.starts.flatMap(timingsFor).filter((timing) => TimingSchema.safeParse(timing).success)
    .filter((timing) => !seen.has(JSON.stringify(timing)) && seen.add(JSON.stringify(timing)));
  const previous = routineIdsOf(tic.agent);
  const live = new Set((await listRoutines(ticId)).map((item) => item.id));
  const kept = previous.filter((id) => live.has(id));
  const ids: string[] = [];
  for (const [index, timing] of timings.entries()) {
    const existing = kept[index];
    if (existing) {
      await updateRoutine(ticId, existing, { title, instruction: agent.instructions, timing, private: agent.privateOnMac });
      ids.push(existing);
    } else {
      ids.push((await createRoutine(ticId, { kind: 'routine', title, instruction: agent.instructions, timing, private: agent.privateOnMac })).id);
    }
  }
  for (const id of ids) await setRoutineEnabled(ticId, id, agent.paused !== true);
  for (const id of previous) if (!ids.includes(id)) await removeRoutine(ticId, id).catch(() => undefined);
  const { routineId: _legacy, ...rest } = agent as AgentSpec & { paused?: boolean; routineId?: string };
  return setTicAgent(ticId, { ...rest, paused: agent.paused === true, routineIds: ids });
}

/** Takes the agent off the Tic and removes its routines. The Tic and its chat stay. */
export async function dropAgent(ticId: string): Promise<TicProfile> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  for (const id of routineIdsOf(tic?.agent)) await removeRoutine(ticId, id).catch(() => undefined);
  return setTicAgent(ticId, null);
}
