/**
 * The agent turns this window has running, by film. A film works one turn at a time: a second is refused with a plain line. The
 * start page's turn moves to its film when the film is made, so the film page can show it, and Stop works from either place.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { agent, stopFilmTurn, type AgentEvent, type AgentInput } from '../api';

export const BUSY_LINE = 'The agent is already working on this film. Wait for it to finish, or press Stop.';

interface Running { abort: AbortController; key: string }
const running = new Map<string, Running>();
const errors = new Map<string, string>();
const listeners = new Set<() => void>();
let seq = 0;

const tell = () => listeners.forEach((l) => l());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export interface TurnState { running: boolean; error: string | null }

/** Whether a turn runs on this film, and the last error it gave. */
export function useTurn(filmId: string): TurnState {
  const key = useSyncExternalStore(
    subscribe,
    () => JSON.stringify([running.has(filmId), errors.get(filmId) ?? null]),
    () => JSON.stringify([false, null]),
  );
  return useMemo(() => {
    const [isRunning, error] = JSON.parse(key) as [boolean, string | null];
    return { running: isRunning, error };
  }, [key]);
}

/** Stops the turn that runs on this film. The server is told, because closing this window's stream leaves the turn running. */
export async function stopTurn(filmId: string): Promise<void> {
  await stopFilmTurn(filmId).catch(() => undefined);
  running.get(filmId)?.abort.abort();
}

/**
 * Runs one turn. With no film id the turn makes a film; its id arrives as a `film` event and the turn is kept under that id from
 * then on. Resolves when the turn ends, whatever the outcome.
 */
export async function runTurn(input: AgentInput, onEvent: (e: AgentEvent) => void): Promise<void> {
  const filmId = input.projectId;
  if (filmId && running.has(filmId)) {
    onEvent({ type: 'error', code: 'busy', message: BUSY_LINE });
    return;
  }
  let key = filmId ?? `new-${++seq}`;
  const turn: Running = { abort: new AbortController(), key };
  running.set(key, turn);
  if (filmId) errors.delete(filmId);
  tell();
  const relay = (e: AgentEvent) => {
    if (e.type === 'film' && e.id !== key) {
      running.delete(key);
      key = e.id;
      turn.key = key;
      running.set(key, turn);
      tell();
    }
    if (e.type === 'error' && e.code !== 'busy') {
      errors.set(key, e.message);
      tell();
    }
    onEvent(e);
  };
  try {
    await agent(input, relay, turn.abort.signal);
  } finally {
    if (running.get(key) === turn) running.delete(key);
    tell();
  }
}
