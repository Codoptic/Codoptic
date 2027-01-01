/**
 * How many cards are live at once. Opening one more than MAX_LIVE_CARDS evicts the least recently used: its frame is
 * dropped and it shows its text until the person opens it again. Stop ends every live card. Client-safe, one store per page.
 */
import { MAX_LIVE_CARDS } from './constants';

export type LiveEvent = { type: 'evicted' | 'stopped'; id: string };
type Listener = (event: LiveEvent) => void;

const order: string[] = [];
/** The conversation each live card is in. A card claimed without one is not stopped with a conversation. */
const owner = new Map<string, string>();
const listeners = new Set<Listener>();

function emit(event: LiveEvent) {
  for (const listener of [...listeners]) listener(event);
}

/** Make a card live (or keep it live). Returns the card evicted to make room, if any. */
export function claimLive(id: string, max = MAX_LIVE_CARDS, conversation?: string): { evicted?: string } {
  const at = order.indexOf(id);
  if (at >= 0) order.splice(at, 1);
  order.push(id);
  if (conversation !== undefined) owner.set(id, conversation);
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
  owner.delete(id);
}

export function isLive(id: string): boolean {
  return order.includes(id);
}

/**
 * Where a card's view goes when its read finishes: live only while it still holds one of the live places. A card moved out of the
 * way while it was still being read (a page load with more cards than places) must not be shown live by its own read.
 */
export function liveOrParked(id: string): 'live' | 'parked' {
  return isLive(id) ? 'live' : 'parked';
}

export function liveCount(): number {
  return order.length;
}

/** Stop: every live card is dropped from the store and told so. For the app view page only: a chat's Stop uses stopConversationLive. */
export function stopAllLive(): void {
  owner.clear();
  for (const id of order.splice(0)) emit({ type: 'stopped', id });
}

/** Stop in a chat: only the cards of that conversation are dropped and told so. The other conversations' cards stay live. */
export function stopConversationLive(conversation: string): void {
  for (const id of [...order]) {
    if (owner.get(id) !== conversation) continue;
    order.splice(order.indexOf(id), 1);
    owner.delete(id);
    emit({ type: 'stopped', id });
  }
}

export function subscribeLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget everything. */
export function resetLiveForTests(): void {
  order.splice(0);
  owner.clear();
  listeners.clear();
}
