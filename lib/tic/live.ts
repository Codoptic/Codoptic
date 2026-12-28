/**
 * What Tic is doing right now: the one running turn for each Tic, the words of the reply as they are written, and each
 * tool step. Nothing here is saved. The conversation is saved when each model reply ends; this is what the screens follow
 * while it is written. Listeners are called at once, in order, so a stream never misses a change.
 */
import { randomBytes } from 'node:crypto';
import { shared } from './shared';

export interface LiveStep {
  id: string;
  tool: string;
  done: boolean;
  failed?: boolean;
}

export interface LiveTurn {
  id: string;
  controller: AbortController;
  startedAt: number;
  /** Words of the model reply being written now. Cleared when that reply is saved. */
  text: string;
  steps: LiveStep[];
}

export interface LiveSnapshot {
  turn: string;
  text: string;
  steps: LiveStep[];
  startedAt: number;
}

export type TicEvent =
  /** Something a screen shows may have changed: the conversation, approvals, the queue or whether Tic is busy. */
  | { type: 'changed' }
  | { type: 'delta'; turn: string; text: string }
  /** The reply being written was saved, so its words are no longer live. */
  | { type: 'settled'; turn: string }
  | { type: 'step'; turn: string; steps: LiveStep[]; startedAt: number }
  | { type: 'ended'; turn: string };

type Listener = (event: TicEvent) => void;

const turns = shared('live.turns', () => new Map<string, LiveTurn>());
const listeners = shared('live.listeners', () => new Map<string, Set<Listener>>());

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

export function startTurn(ticId: string): LiveTurn {
  const turn: LiveTurn = {
    id: `turn_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
    controller: new AbortController(),
    startedAt: Date.now(),
    text: '',
    steps: [],
  };
  turns.set(ticId, turn);
  changed(ticId);
  return turn;
}

export function endTurn(ticId: string, turn: LiveTurn): void {
  if (turns.get(ticId) !== turn) return;
  turns.delete(ticId);
  emit(ticId, { type: 'ended', turn: turn.id });
  changed(ticId);
}

/** Stops the running turn, if there is one. */
export function stopTurn(ticId: string): void {
  turns.get(ticId)?.controller.abort();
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
  emit(ticId, { type: 'step', turn: turn.id, steps: turn.steps.map((step) => ({ ...step })), startedAt: turn.startedAt });
}

export function stepEnd(ticId: string, id: string, failed: boolean): void {
  const turn = turns.get(ticId);
  const step = turn?.steps.find((item) => item.id === id && !item.done);
  if (!turn || !step) return;
  step.done = true;
  if (failed) step.failed = true;
  emit(ticId, { type: 'step', turn: turn.id, steps: turn.steps.map((item) => ({ ...item })), startedAt: turn.startedAt });
}

export function liveOf(ticId: string): LiveSnapshot | null {
  const turn = turns.get(ticId);
  return turn ? { turn: turn.id, text: turn.text, steps: turn.steps.map((step) => ({ ...step })), startedAt: turn.startedAt } : null;
}
