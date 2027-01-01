/**
 * How many cards are live at once. Opening one more than MAX_LIVE_CARDS evicts the least recently used: its frame is
 * dropped and it shows its text until the person opens it again. Stop ends every live card. Client-safe, one store per page.
 */
import { MAX_LIVE_CARDS } from './constants';

export type LiveEvent = { type: 'evicted' | 'stopped'; id: string };
type Listener = (event: LiveEvent) => void;

const order: string[] = [];
const listeners = new Set<Listener>();

function emit(event: LiveEvent) {
  for (const listener of [...listeners]) listener(event);
}

/** Make a card live (or keep it live). Returns the card evicted to make room, if any. */
export function claimLive(id: string, max = MAX_LIVE_CARDS): { evicted?: string } {
  const at = order.indexOf(id);
  if (at >= 0) order.splice(at, 1);
  order.push(id);
  let evicted: string | undefined;
  while (order.length > max) {
    evicted = order.shift();
    if (evicted !== undefined) emit({ type: 'evicted', id: evicted });
  }
  return evicted === undefined ? {} : { evicted };
}

export function releaseLive(id: string): void {
  const at = order.indexOf(id);
  if (at >= 0) order.splice(at, 1);
}

export function isLive(id: string): boolean {
  return order.includes(id);
}

export function liveCount(): number {
  return order.length;
}

/** Stop: every live card is dropped from the store and told so. */
export function stopAllLive(): void {
  for (const id of order.splice(0)) emit({ type: 'stopped', id });
}

export function subscribeLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget everything. */
export function resetLiveForTests(): void {
  order.splice(0);
  listeners.clear();
}
