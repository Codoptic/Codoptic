/**
 * A small event interface for "when this happens, do that". A listener registers once and is told each Tic event as a kind,
 * a plain description, a stable id and the time. The id is made from the Tic, the kind and the change itself, so the same
 * change is delivered once, however many times it is seen. Listeners never change the event.
 *
 * Memory: the "already delivered" record is kept in this process only, so a restart forgets it. A listener that must not act
 * twice keeps its own record of the ids it has handled (saved where it acts), and checks that before it acts on an event.
 */
import { createHash } from 'node:crypto';
import { processShared } from '@/lib/processShared';

export type TicEventKind = 'watch.changed' | 'tidy.finished' | 'meeting.prepared';

export interface TicEvent {
  kind: TicEventKind;
  /** Plain words, as the person would read them. */
  description: string;
  /** Stable: the same Tic, kind and change give the same id. */
  id: string;
  /** When Tic saw it, in milliseconds since the epoch. */
  at: number;
  ticId: string;
}

export type TicListener = (event: TicEvent) => void | Promise<void>;

const MAX_REMEMBERED = 1_000;
const listeners = processShared<Set<TicListener>>('tic.events.listeners', () => new Set());
const delivered = processShared<Set<string>>('tic.events.delivered', () => new Set());

/** Registers a listener. Returns the function that removes it. */
export function onTicEvent(listener: TicListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The stable id for a change: the same inputs always give the same id. */
export function eventId(ticId: string, kind: TicEventKind, key: string): string {
  return createHash('sha256').update(`${ticId}\u0000${kind}\u0000${key}`).digest('hex').slice(0, 16);
}

/**
 * Tells every listener about one event, once per id. `key` names the change (for a watch, the watch and what it found), so a
 * repeat of the same change is not delivered again. A listener that fails does not stop the others.
 */
export async function emitTicEvent(input: { kind: TicEventKind; ticId: string; description: string; key: string; at?: number }): Promise<TicEvent | undefined> {
  const id = eventId(input.ticId, input.kind, input.key);
  if (delivered.has(id)) return undefined;
  delivered.add(id);
  if (delivered.size > MAX_REMEMBERED) delivered.delete(delivered.values().next().value as string);
  const event: TicEvent = { kind: input.kind, description: input.description, id, at: input.at ?? Date.now(), ticId: input.ticId };
  for (const listener of [...listeners]) {
    try {
      await listener(event);
    } catch {
      // One listener's failure is not the watch's failure.
    }
  }
  return event;
}
