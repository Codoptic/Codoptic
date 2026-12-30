/**
 * Running on its own. One run looks for new items, handles each one, and keeps a small memory of what it has handled, so
 * a run never repeats finished work. An item is marked "in flight" before it is handled: if the app stops in the middle,
 * that item is reported as possibly done and is not sent again. Three failures in a row stop the agent and say why.
 * A run that finds nothing says so in one line, unless the agent is set to stay silent. Two runs of one agent never overlap.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { JobSpec } from '../jobs';
import { ticFolder } from '../store';

/** How many handled items are remembered. The oldest are forgotten after this. */
export const HANDLED_MEMORY = 500;
/** Failures in a row that stop an agent. */
export const FAILURE_LIMIT = 3;

export interface AgentItem {
  id: string;
  title: string;
}

export interface AgentWork {
  /** Items that might need handling: the agent decides which are new by its memory. */
  listItems(): Promise<AgentItem[]>;
  /** Handles one item and returns one line for the person. Throws when it fails. */
  handle(item: AgentItem): Promise<string>;
}

export interface RunState {
  handled: string[];
  /** Set when an item was started and the run ended before it finished. */
  inFlight?: { id: string; title: string; at: number };
  failures: number;
  /** Set when the agent has stopped itself: the reason, shown to the person. */
  stoppedReason?: string;
  lastRunAt?: number;
}

export const EMPTY_STATE: RunState = { handled: [], failures: 0 };

export type RunOutcome =
  | { status: 'busy' }
  | { status: 'stopped'; reason: string; state: RunState }
  | { status: 'nothing'; line?: string; state: RunState }
  | { status: 'done'; handled: number; failed: number; lines: string[]; interrupted: string[]; state: RunState };

/** Runs at most once at a time per agent, within this process. */
const running = new Set<string>();

export interface RunOptions {
  agentKey: string;
  work: AgentWork;
  load: () => Promise<RunState>;
  save: (state: RunState) => Promise<void>;
  /** Stay silent when there is nothing new. */
  silent: boolean;
  now: number;
}

export async function runAgentOnce(options: RunOptions): Promise<RunOutcome> {
  if (running.has(options.agentKey)) return { status: 'busy' };
  running.add(options.agentKey);
  try {
    let state = await options.load();
    const interrupted: string[] = [];
    if (state.inFlight) {
      // The last run stopped inside this item: it is not sent again, and the person is told to check it.
      interrupted.push(state.inFlight.title);
      state = remember({ ...state, inFlight: undefined }, state.inFlight.id);
      await options.save(state);
    }
    if (state.stoppedReason) return { status: 'stopped', reason: state.stoppedReason, state };
    const seen = new Set(state.handled);
    const fresh = (await options.work.listItems()).filter((item) => !seen.has(item.id));
    if (!fresh.length) {
      state = { ...state, lastRunAt: options.now };
      await options.save(state);
      return { status: 'nothing', ...(options.silent ? {} : { line: 'Nothing new since the last run.' }), state };
    }
    const lines: string[] = [];
    let failed = 0;
    for (const item of fresh) {
      state = { ...state, inFlight: { id: item.id, title: item.title, at: options.now } };
      await options.save(state);
      // Only the item's own failure is caught here. A save that fails means the app stopped, and that must reach the caller.
      let line: string | undefined;
      let message = '';
      try {
        line = await options.work.handle(item);
      } catch (error) {
        message = error instanceof Error ? error.message : 'an error';
      }
      if (line !== undefined) {
        lines.push(line);
        state = remember({ ...state, inFlight: undefined, failures: 0 }, item.id);
        await options.save(state);
        continue;
      }
      failed += 1;
      state = { ...state, inFlight: undefined, failures: state.failures + 1 };
      if (state.failures >= FAILURE_LIMIT) {
        const reason = `Stopped itself after ${FAILURE_LIMIT} failures in a row. The last one: ${message}`;
        state = { ...state, stoppedReason: reason };
        await options.save(state);
        return { status: 'stopped', reason, state };
      }
      await options.save(state);
    }
    state = { ...state, lastRunAt: options.now };
    await options.save(state);
    return { status: 'done', handled: lines.length, failed, lines, interrupted, state };
  } finally {
    running.delete(options.agentKey);
  }
}

function remember(state: RunState, id: string): RunState {
  return { ...state, handled: [...state.handled.filter((entry) => entry !== id), id].slice(-HANDLED_MEMORY) };
}

/** The run's memory, kept in the Tic's folder so a restart keeps it. A missing or unreadable file is an empty memory. */
export function stateFile(ticId: string, agentName: string): string {
  const safe = agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'agent';
  return path.join(ticFolder(ticId), 'agents', 'state', `${safe}.json`);
}

export async function loadRunState(ticId: string, agentName: string): Promise<RunState> {
  try {
    const parsed = JSON.parse(await readFile(stateFile(ticId, agentName), 'utf8')) as Partial<RunState>;
    return { ...EMPTY_STATE, ...parsed, handled: Array.isArray(parsed.handled) ? parsed.handled.map(String) : [] };
  } catch {
    return { ...EMPTY_STATE, handled: [] };
  }
}

export async function saveRunState(ticId: string, agentName: string, state: RunState): Promise<void> {
  await mkdir(path.dirname(stateFile(ticId, agentName)), { recursive: true });
  await writeFileAtomic(stateFile(ticId, agentName), `${JSON.stringify(state, null, 2)}\n`);
}

/** The run as a job, so it shows beside the chat and survives a restart like any other job. */
export function agentJobSpec(options: { ticId: string; agentName: string; work: AgentWork; silent: boolean; now: () => number }): JobSpec {
  return {
    name: `Agent: ${options.agentName}`.slice(0, 60),
    kind: 'task',
    run: async () => {
      const outcome = await runAgentOnce({
        agentKey: `${options.ticId}:${options.agentName}`,
        work: options.work,
        load: () => loadRunState(options.ticId, options.agentName),
        save: (state) => saveRunState(options.ticId, options.agentName, state),
        silent: options.silent,
        now: options.now(),
      });
      if (outcome.status === 'busy') return { state: 'failed', summary: 'It is already running.' };
      if (outcome.status === 'stopped') return { state: 'failed', summary: outcome.reason };
      if (outcome.status === 'nothing') return { state: 'done', summary: outcome.line ?? '' };
      const notes = outcome.interrupted.length ? ` Check these, as the last run stopped inside them: ${outcome.interrupted.join(', ')}.` : '';
      return { state: 'done', summary: `${outcome.handled} handled, ${outcome.failed} failed.${notes}` };
    },
  };
}

/** Exposed for tests: how many runs are inside a single agent now. */
export const runningCount = (): number => running.size;
