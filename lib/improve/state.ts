/**
 * The saved state of one improve-by-number loop: its settings, the best version so far, every round, and the try in progress.
 * Written after each measure and each decision, atomically, at mode 0600, under a lock. A restart reads it back; a try that
 * was in progress is recorded as "lost" and its folder is removed by the name recorded here.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../code-space/runtime/atomicWrite';
import { processAlive, withFileLock } from '../code-space/runtime/fileLock';
import type { FrozenManifest } from './frozen';
import type { Direction } from './keepRule';
import type { NumberRule } from './measure';

export const STATE_VERSION = 1;

export type LoopStatus =
  | 'ready'
  | 'running'
  | 'paused'
  /** The run could not start for a reason only the person can fix (no key, model not found, no credit). Starting again goes on. */
  | 'needs_you'
  | 'stopped'
  | 'met'
  | 'stuck'
  | 'out_of_rounds'
  | 'out_of_time'
  | 'tampered'
  | 'failed';

export const TERMINAL: LoopStatus[] = ['stopped', 'met', 'stuck', 'out_of_rounds', 'out_of_time', 'tampered', 'failed'];

/** `no_change`: the run ended and changed no file, so nothing was measured (the number cannot have moved). */
export type RoundStatus = 'kept' | 'discarded' | 'refused' | 'checks_failed' | 'measure_failed' | 'no_change' | 'lost';

export interface RoundRecord {
  n: number;
  /** A short label for the idea, given by the agent. Ideas that failed are ruled out, and the loop needs three kinds before it may stop. */
  idea: string;
  status: RoundStatus;
  /** What the person reads: the numbers that decided it, or what stopped it. */
  reason: string;
  /** Files the change touched. */
  files: string[];
  bestRuns?: number[];
  trialRuns?: number[];
  bestMedian?: number;
  trialMedian?: number;
  /** Absolute gain in the measure's unit (positive is better) and its spread. */
  gain?: number;
  spread?: number;
  commit?: string;
  branch?: string;
  /** The round's run (a run of its own, not a conversation in the list). */
  runId?: string;
  at: number;
}

export interface RunningTry {
  round: number;
  /** The folder of the try. Removed by name on restart. */
  dir: string;
  idea: string;
  /** Process-group id of the measure in progress, if any. Stopped only by this id. */
  measurePid?: number;
  startedAt: number;
}

export interface BestVersion {
  commit: string;
  /** Branch name given when a change is kept. */
  branch: string;
  runs: number[];
  median: number;
}

export interface LoopSettings {
  id: string;
  projectRoot: string;
  /** The person's measure command, run in a try's folder. */
  command: string;
  rule: NumberRule;
  direction: Direction;
  /** Target in the measure's unit. Reaching it is only confirmed by more runs. */
  target?: number;
  /** The project's own checks, run in a try's folder. They must pass before anything is measured. */
  checksCommand?: string;
  /** Runs for the first look (default 5), and the most a comparison may use (10). */
  runsPerMeasure: number;
  maxRuns: number;
  /** Stop after this many rounds without a kept change, once at least three kinds of idea were tried. */
  noGainRounds: number;
  /** Stop after this many rounds in total. Unset means no round limit. */
  maxRounds?: number;
  /** Working time allowed for the whole loop, in ms. */
  timeLimitMs: number;
  /** A measure that runs longer than this is an error. */
  measureTimeoutMs: number;
  /** The run's access level for the measure: true below full access (the default). Matches the agent's own commands. */
  protectProject?: boolean;
}

export interface LoopState {
  version: typeof STATE_VERSION;
  settings: LoopSettings;
  status: LoopStatus;
  /** Why the loop is in this status, in words for the person. */
  note: string;
  /** The version the loop started from; the report compares every kept change with it. */
  start: { commit: string; runs: number[]; median: number } | null;
  best: BestVersion | null;
  frozen: FrozenManifest | null;
  rounds: RoundRecord[];
  /** Ideas that did not work, with why, so they are not tried again. */
  ruledOut: Array<{ idea: string; reason: string }>;
  running: RunningTry | null;
  /** The working-time used so far, in ms. */
  usedMs: number;
  /** Set by the process that is running the loop, so a second window sees it. */
  owner: { pid: number; at: number } | null;
  createdAt: number;
  updatedAt: number;
}

export const stateRoot = (): string => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'improve');

export const stateFile = (id: string): string => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('A loop id may only use letters, digits, - and _.');
  return path.join(stateRoot(), `${id}.json`);
};

export class StateCorrupt extends Error {}

/** Reads the state back. Null when there is none yet. A damaged file is an error, never a silent empty loop. */
export async function loadState(id: string): Promise<LoopState | null> {
  let text: string;
  try {
    text = await fs.readFile(stateFile(id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: LoopState;
  try {
    parsed = JSON.parse(text) as LoopState;
  } catch {
    throw new StateCorrupt(`The saved loop ${id} is damaged and was not read.`);
  }
  if (parsed?.version !== STATE_VERSION || parsed.settings?.id !== id || !Array.isArray(parsed.rounds)) {
    throw new StateCorrupt(`The saved loop ${id} is not in a form this version reads.`);
  }
  return parsed;
}

/**
 * Writes the state: atomic, mode 0600, under the loop's lock. A full disk makes this throw, and the caller pauses the loop.
 * Nothing partial is left: the temporary file is removed on failure by writeFileAtomic.
 */
export async function saveState(state: LoopState, now = Date.now()): Promise<void> {
  const file = stateFile(state.settings.id);
  state.updatedAt = now;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await withFileLock(file, () => writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, 0o600));
}

/** Another live process owns this loop. A dead owner (a crash) does not block a restart. */
export function ownedElsewhere(state: LoopState, me = process.pid): boolean {
  return Boolean(state.owner && state.owner.pid !== me && processAlive(state.owner.pid));
}

/**
 * Prepares a saved loop for a restart: the try that was running becomes "lost" (its folder is returned for removal), the owner
 * is cleared, and the loop is ready to resume at the next round. Nothing is measured or kept here.
 */
export function recoverAfterRestart(state: LoopState, now = Date.now()): { state: LoopState; lostDir: string | null } {
  const next: LoopState = { ...state, rounds: [...state.rounds], owner: null };
  let lostDir: string | null = null;
  if (next.running) {
    lostDir = next.running.dir;
    next.rounds.push({
      n: next.running.round,
      idea: next.running.idea,
      status: 'lost',
      reason: 'The loop stopped during this round, so the change was not measured or kept.',
      files: [],
      at: now,
    });
    next.running = null;
  }
  if (next.status === 'running') {
    next.status = 'ready';
    next.note = 'Resumed after a restart at the next round.';
  }
  return { state: next, lostDir };
}
