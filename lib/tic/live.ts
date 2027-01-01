/**
 * What Tic is doing right now: the one running turn for each Tic, the words of the reply as they are written, and each
 * tool step. Nothing here is saved. The conversation is saved when each model reply ends; this is what the screens follow
 * while it is written. Listeners are called at once, in order, so a stream never misses a change.
 */
import { randomBytes } from 'node:crypto';
import { shared } from './shared';
import type { Via } from './types';

export interface LiveStep {
  id: string;
  tool: string;
  done: boolean;
  failed?: boolean;
  /** Words under a running step, such as what a server call waits for. Set and cleared while it runs. */
  note?: string;
}

export interface LiveTurn {
  id: string;
  controller: AbortController;
  startedAt: number;
  /** Who started the run: the person's phone or Mac, Telegram, email, a routine or a check-in. */
  via: Via;
  /** Set when the run is stopped to take the person's new message next. */
  redirected: boolean;
  /** Set when the run is stopped so a message sent a moment ago is answered with the next one: no note is written. */
  merged?: boolean;
  /** Set when a check-in is stopped because the person wrote: it is not their stop, and it runs again at its next time. */
  aside?: boolean;
  /** Words of the model reply being written now. Cleared when that reply is saved. */
  text: string;
  steps: LiveStep[];
  /** Why nothing is showing yet, in words for the person, such as a model still loading. */
  waiting?: string;
  /** Picture jobs this turn started: each shows its own line in the chat while it is made. */
  jobs?: string[];
}

export interface LiveSnapshot {
  turn: string;
  via: Via;
  text: string;
  steps: LiveStep[];
  startedAt: number;
  waiting?: string;
  jobs?: string[];
}

export type RunOutcome = 'done' | 'stopped' | 'redirected' | 'failed';

/** One step of a finished run: the tool's name and how it ended. Never what the tool read or wrote. */
export interface RunStep {
  tool: string;
  status: 'done' | 'failed' | 'stopped';
}

/** A run that has finished, kept for the activity list. */
export interface RunRecord {
  id: string;
  via: Via;
  startedAt: number;
  endedAt: number;
  outcome: RunOutcome;
  steps: RunStep[];
}

/** Finished runs kept for each Tic, newest first. */
export const RECENT_RUNS = 8;

export type TicEvent =
  /** Something a screen shows may have changed: the conversation, approvals, the queue or whether Tic is busy. */
  | { type: 'changed' }
  | { type: 'delta'; turn: string; text: string }
  /** The reply being written was saved, so its words are no longer live. */
  | { type: 'settled'; turn: string }
  | { type: 'step'; turn: string; steps: LiveStep[]; startedAt: number; via: Via }
  | { type: 'ended'; turn: string };

type Listener = (event: TicEvent) => void;

const turns = shared('live.turns', () => new Map<string, LiveTurn>());
const listeners = shared('live.listeners', () => new Map<string, Set<Listener>>());
const recentRuns = shared('live.recentRuns', () => new Map<string, RunRecord[]>());

/** Calls the listener for one Tic's events, or for every Tic when no id is given. Returns how to stop listening. */
export function subscribe(ticId: string, listener: Listener): () => void {
  const set = listeners.get(ticId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(ticId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(ticId) === set) listeners.delete(ticId);
  };
}

function emit(ticId: string | undefined, event: TicEvent): void {
  const sets = ticId === undefined ? [...listeners.values()] : [listeners.get(ticId) ?? new Set<Listener>()];
  for (const set of sets) {
    for (const listener of [...set]) {
      try {
        listener(event);
      } catch {
        // A screen that broke must not stop Tic.
      }
    }
  }
}

/** Something was saved for this Tic, or for every Tic when no id is given (the list of Tics changed). */
export function changed(ticId?: string): void {
  emit(ticId, { type: 'changed' });
}

export const busy = (ticId: string): boolean => turns.has(ticId);
export const currentTurn = (ticId: string): LiveTurn | undefined => turns.get(ticId);

/** Lists a picture job the running turn started, so its line shows while the picture is made. */
export function addLiveJob(ticId: string, jobId: string): void {
  const turn = turns.get(ticId);
  if (!turn) return;
  turn.jobs = [...(turn.jobs ?? []), jobId];
  changed(ticId);
}

export function startTurn(ticId: string, via: Via): LiveTurn {
  const turn: LiveTurn = {
    id: `turn_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
    controller: new AbortController(),
    startedAt: Date.now(),
    via,
    redirected: false,
    text: '',
    steps: [],
  };
  turns.set(ticId, turn);
  changed(ticId);
  return turn;
}

/** Ends the running turn and keeps it in the recent runs, with its steps by name and outcome. */
export function endTurn(ticId: string, turn: LiveTurn, outcome: RunOutcome): void {
  if (turns.get(ticId) !== turn) return;
  const record: RunRecord = {
    id: turn.id,
    via: turn.via,
    startedAt: turn.startedAt,
    endedAt: Date.now(),
    outcome,
    steps: turn.steps.map((step) => ({ tool: step.tool, status: step.failed ? 'failed' : step.done ? 'done' : 'stopped' })),
  };
  recentRuns.set(ticId, [record, ...(recentRuns.get(ticId) ?? [])].slice(0, RECENT_RUNS));
  turns.delete(ticId);
  emit(ticId, { type: 'ended', turn: turn.id });
  changed(ticId);
}

/** Finished runs for one Tic, newest first. */
export function recentRunsOf(ticId: string): RunRecord[] {
  return (recentRuns.get(ticId) ?? []).map((run) => ({ ...run, steps: run.steps.map((step) => ({ ...step })) }));
}

/** Stops the running turn, if there is one. With `redirect`, the run is marked as stopped to take a new message next. */
export function stopTurn(ticId: string, options: { redirect?: boolean; merge?: boolean } = {}): void {
  const turn = turns.get(ticId);
  if (!turn) return;
  if (options.redirect) turn.redirected = true;
  if (options.merge) turn.merged = true;
  turn.controller.abort();
}

/** Stops a check-in that is running, so the person's message does not wait behind Tic's own looking-around. */
export function standAsideFor(ticId: string, via: Via): void {
  const turn = turns.get(ticId);
  if (turn?.via !== 'checkin' || via === 'checkin' || via === 'routine' || via === 'goal' || via === 'tic') return;
  turn.aside = true;
  turn.controller.abort();
}

/** Says why the running turn has nothing to show yet, or clears it. */
export function setWaiting(ticId: string, waiting?: string): void {
  const turn = turns.get(ticId);
  if (!turn || turn.waiting === waiting) return;
  turn.waiting = waiting;
  changed(ticId);
}

export function liveDelta(ticId: string, text: string): void {
  const turn = turns.get(ticId);
  if (!turn || !text) return;
  turn.text += text;
  emit(ticId, { type: 'delta', turn: turn.id, text });
}

/** The reply being written has been saved: its words are no longer live. */
export function settleText(ticId: string): void {
  const turn = turns.get(ticId);
  if (!turn) return;
  turn.text = '';
  emit(ticId, { type: 'settled', turn: turn.id });
  changed(ticId);
}

export function stepStart(ticId: string, id: string, tool: string): void {
  const turn = turns.get(ticId);
  if (!turn) return;
  turn.steps.push({ id, tool, done: false });
  emit(ticId, { type: 'step', turn: turn.id, steps: turn.steps.map((step) => ({ ...step })), startedAt: turn.startedAt, via: turn.via });
}

/** Sets or clears the words under the last running step of this tool. Nothing is kept after the step ends. */
export function stepNote(ticId: string, tool: string, note?: string): void {
  const turn = turns.get(ticId);
  const step = turn && [...turn.steps].reverse().find((item) => item.tool === tool && !item.done);
  if (!turn || !step || step.note === note) return;
  step.note = note;
  emit(ticId, { type: 'step', turn: turn.id, steps: turn.steps.map((item) => ({ ...item })), startedAt: turn.startedAt, via: turn.via });
}

export function stepEnd(ticId: string, id: string, failed: boolean): void {
  const turn = turns.get(ticId);
  const step = turn?.steps.find((item) => item.id === id && !item.done);
  if (!turn || !step) return;
  step.done = true;
  if (failed) step.failed = true;
  emit(ticId, { type: 'step', turn: turn.id, steps: turn.steps.map((item) => ({ ...item })), startedAt: turn.startedAt, via: turn.via });
}

export function liveOf(ticId: string): LiveSnapshot | null {
  const turn = turns.get(ticId);
  return turn ? { turn: turn.id, via: turn.via, text: turn.text, steps: turn.steps.map((step) => ({ ...step })), startedAt: turn.startedAt, ...(turn.waiting ? { waiting: turn.waiting } : {}), ...(turn.jobs?.length ? { jobs: [...turn.jobs] } : {}) } : null;
}
