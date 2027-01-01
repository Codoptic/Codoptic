import { readdir } from 'node:fs/promises';
import path from 'node:path';
/**
 * What the Agents screen shows for each agent: the plain-words summary, its schedule, what it may send to, how many it has
 * sent today, and what it did. The file behind it is included for export, and only the agent's own file is shown.
 */
import { listRoutines } from '../routines';
import { routineIdsOf } from './agentRoutine';
import { readVersion } from './agentStore';
import { clockWords, startWords } from './words';
import { readRoutineHistory } from '../routines';
import { readSettings } from '../settings';
import { watchStartState } from './watchStart';
import { resolveAgentSkills, type AgentSkillView } from './agentSkills';
import { listTics, ticFolder } from '../store';
import { jobViews, type JobState, type TicJobView } from '../jobs';
import { agentHistory } from './agentStore';
import type { TicProfile } from '../types';
import type { AgentFile } from './agentFile';
import { GRANT_DAILY_MAX, loadGrants, type GrantEntry } from './grants';
import { labelOfEnd, localZone } from './agreementEnd';
import { dayKeyOf } from './grantRun';
import { describeAgent, exportAgent, type PlainSummary } from './shareAgent';
import { GRANTABLE_SEND_TOOLS } from './sendScope';

/** An agent's latest comparison, read from its own Tic's jobs, so the agent's page shows its progress, Stop and result. */
export interface AgentComparison {
  id: string;
  state: JobState;
  progress: string;
  summary?: string;
  /** Continue is offered only when the comparison can run again safely (cut off by a restart, or stopped). */
  canContinue: boolean;
}

/** The job in Jobs that is this agent's comparison most recently started, or null when there is none. */
export function latestComparisonOf(jobs: TicJobView[], agentName: string): AgentComparison | null {
  const found = jobs.filter((job) => job.kind === 'compare' && job.name === `Compare ${agentName}`).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!found) return null;
  return { id: found.id, state: found.state, progress: found.progress, ...(found.summary ? { summary: found.summary } : {}), canContinue: found.canContinue };
}

export interface AgentCard {
  ticId: string;
  name: string;
  paused: boolean;
  /** The saved how-tos it may follow, and whether each is installed. */
  skills: AgentSkillView[];
  /** Servers the agent may use, by name. */
  servers: string[];
  /** Why it stopped by itself, such as three failures in a row. Empty when paused by the person. */
  pausedReason?: string;
  summary: PlainSummary;
  /** Schedule words, e.g. "weekdays 08:30", or "Only when you ask". */
  when: string;
  /** The agent's routines, so Run now can run each one as its schedule would. */
  routineIds: string[];
  nextRunAt: number | null;
  /** Who it may send to, the daily count and what has been used today, and the end date. Null when nothing is agreed. */
  agreement: { recipients: string[]; dailyCap: number; usedToday: number; endsAt: number; endsLabel: string } | null;
  /** The most sends a day the engine accepts for an agreement: the agent's own count, within the top limit. */
  dailyMax: number;
  /** What the agent needs before it can send, in plain words. */
  needs: string[];
  log: Array<Pick<GrantEntry, 'at' | 'to' | 'ref' | 'status' | 'undo'>>;
  /** The agent's file, for export. Contains no grant and no recipient list other than what it asks for. */
  file: string;
  /** Earlier versions kept under history, newest first, each with what it did in plain words. */
  versions: Array<{ version: number; does: string }>;
  /** The last runs, newest first, with what happened (ran, held, skipped, missed, failed) and any note. */
  runs: Array<{ at: number; outcome: string; note?: string }>;
  /** Set when the next run falls in quiet hours: the time the hold ends, in words, e.g. "7:00 am". */
  nextHeld?: string;
  /** Watch starts still waiting, and those that failed every try with the reason. */
  watchStarts: { waiting: number; failed: Array<{ watch: string; reason: string }> };
  /** The latest comparison of this agent, from its own Tic's jobs. Null when it has never been compared. */
  comparison: AgentComparison | null;
  /** How many examples it has. Compare needs at least one. */
  examples: number;
  /** Whether an earlier version is kept to compare with. Compare needs one. */
  hasEarlier: boolean;
}

const minutesOf = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** True when a time of day (local) falls inside a quiet span, which may run past midnight. */
const inQuietSpan = (at: number, from: string, to: string): boolean => {
  const date = new Date(at);
  const minute = date.getHours() * 60 + date.getMinutes();
  const start = minutesOf(from);
  const end = minutesOf(to);
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
};

export async function agentCardsOf(tics: TicProfile[], connected: readonly string[], now = Date.now()): Promise<AgentCard[]> {
  const cards: AgentCard[] = [];
  for (const tic of tics.filter((item) => item.agent)) {
    const spec = tic.agent!;
    const agent: AgentFile = { name: tic.name, ...stripSpec(spec) };
    const routines = await listRoutines(tic.id);
    const owned = routines.filter((item) => routineIdsOf(spec).includes(item.id));
    const nextAt = owned.map((item) => item.nextAt).filter((at): at is number => typeof at === 'number').sort((a, b) => a - b)[0] ?? null;
    const ownIds = new Set(owned.map((item) => item.id));
    const runs = (await readRoutineHistory(tic.id, 200)).filter((run) => ownIds.has(run.routineId)).slice(0, 5).map((run) => ({ at: run.at, outcome: run.outcome, ...(run.note ? { note: run.note } : {}) }));
    const quiet = (await readSettings(tic.id)).quiet;
    const nextHeld = nextAt !== null && quiet && inQuietSpan(nextAt, quiet.from, quiet.to) ? clockWords(quiet.to) : undefined;
    const watchStarts = await watchStartState(tic.id);
    const comparison = latestComparisonOf(await jobViews(tic.id), tic.name);
    const earlier = (await agentHistory(tic.id, tic.name)).length > 0;
    const grants = (await loadGrants(tic.id)).filter((grant) => grant.revokedAt === undefined && grant.endsAt > now);
    const grant = grants.at(-1);
    const today = dayKeyOf(now);
    const needs: string[] = [];
    if (!agent.tools.some((tool) => GRANTABLE_SEND_TOOLS.has(tool)) && agent.sendsTo.length) needs.push('Connect your mail to let it send');
    for (const tool of agent.tools) if (!connected.includes(tool)) needs.push(`${tool} is not connected yet`);
    if (agent.sendsTo.length && !grant) needs.push('Agree its sends to let it email anyone');
    const versions = await Promise.all((await versionsOf(tic.id, tic.name)).map(async (version) => ({ version, does: (await readVersion(tic.id, tic.name, version))?.purpose ?? 'Could not be read.' })));
    cards.push({
      ticId: tic.id,
      name: tic.name,
      paused: spec.paused === true,
      ...(spec.pausedReason ? { pausedReason: spec.pausedReason } : {}),
      summary: describeAgent(agent, connected),
      when: agent.starts.filter((start) => start !== 'asked').map(startWords).join('; ') || 'Only when you ask',
      skills: (await resolveAgentSkills(tic.id, agent)).views,
      servers: [...agent.servers],
      routineIds: owned.map((item) => item.id),
      nextRunAt: nextAt,
      runs,
      ...(nextHeld ? { nextHeld } : {}),
      watchStarts,
      agreement: grant ? { recipients: grant.recipients, dailyCap: grant.dailyCap, usedToday: grant.days[today] ?? 0, endsAt: grant.endsAt, endsLabel: labelOfEnd(grant.endsAt, localZone()) } : null,
      dailyMax: Math.min(GRANT_DAILY_MAX, agent.limits.sendsPerDay),
      needs,
      log: (grant?.log ?? []).slice(-10).reverse().map((entry) => ({ at: entry.at, to: entry.to, ref: entry.ref, status: entry.status, undo: entry.undo })),
      file: exportAgent(agent).text,
      versions,
      comparison,
      examples: agent.examples.length,
      hasEarlier: earlier,
    });
  }
  return cards;
}

function stripSpec(spec: NonNullable<TicProfile['agent']>): Omit<AgentFile, 'name'> {
  const copy: Partial<NonNullable<TicProfile['agent']>> = { ...spec };
  delete copy.paused;
  delete copy.routineId;
  delete copy.routineIds;
  delete copy.pausedReason;
  return copy as Omit<AgentFile, 'name'>;
}

/** Version numbers of the earlier files kept for an agent, newest first. */
async function versionsOf(ticId: string, name: string): Promise<number[]> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'agent';
  const names = await readdir(path.join(ticFolder(ticId), 'agents', 'history')).catch(() => [] as string[]);
  return names.map((file) => new RegExp(`^${slug}\\.v(\\d+)\\.md$`).exec(file)?.[1]).filter((value): value is string => value !== undefined).map(Number).sort((a, b) => b - a);
}

export async function allAgentCards(connected: readonly string[]): Promise<AgentCard[]> {
  return agentCardsOf(await listTics(), connected);
}
