import type { AgentEventType } from './events';
import { processShared } from '@/lib/processShared';

export type SteerMode = 'queue' | 'steer' | 'interrupt';

export interface SteerMessage {
  id: string;
  text: string;
  mode: SteerMode;
  createdAt: number;
  /** Instructions the agent reads with the message; the person's own bubble shows only `text`. */
  note?: string;
}

const queues = processShared('steerQueue.queues', () => new Map<string, SteerMessage[]>());
const arrivals = processShared('steerQueue.arrivals', () => new Map<string, Set<() => void>>());
const listeners = processShared('steerQueue.listeners', () => new Map<string, Set<() => void>>());

/**
 * Calls `listener` when a `steer` message arrives for this run. The loop uses it to cut off a model reply that is
 * still streaming. Returns the function that stops listening.
 */
export const onSteerArrival = (runId: string, listener: () => void): (() => void) => listen(listeners, runId, listener);

/** Calls `listener` when any message arrives for this run, a queued one included: a run that only waits has nothing better to do. */
export const onMessageArrival = (runId: string, listener: () => void): (() => void) => listen(arrivals, runId, listener);

function listen(to: Map<string, Set<() => void>>, runId: string, listener: () => void): () => void {
  const set = to.get(runId) ?? new Set<() => void>();
  set.add(listener);
  to.set(runId, set);
  return () => {
    set.delete(listener);
    if (!set.size) to.delete(runId);
  };
}

/** True when a `steer` message is waiting for this run. A `queue` message waits for the turn boundary instead. */
export function hasPendingSteer(runId: string): boolean {
  return (queues.get(runId) ?? []).some((item) => item.mode === 'steer' && item.text);
}

/** Messages a run can have waiting. Past this the newest is refused, so a flood cannot grow the queue without limit (F-15). */
export const MAX_WAITING_STEERS = 100;

export function enqueueSteer(runId: string, text: string, mode: SteerMode = 'queue', note?: string): SteerMessage {
  if ((queues.get(runId) ?? []).length >= MAX_WAITING_STEERS) throw new Error('Too many messages are waiting for this run. Let it take the ones it has first.');
  const message: SteerMessage = {
    id: `steer:${runId}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    text: text.trim(),
    mode,
    createdAt: Date.now(),
    ...(note?.trim() ? { note: note.trim() } : {}),
  };
  const existing = queues.get(runId) ?? [];
  existing.push(message);
  queues.set(runId, existing);
  if (mode === 'steer' && message.text) for (const listener of [...(listeners.get(runId) ?? [])]) listener();
  if (message.text) for (const listener of [...(arrivals.get(runId) ?? [])]) listener();
  return message;
}

export function drainSteerQueue(runId: string): SteerMessage[] {
  const items = queues.get(runId) ?? [];
  queues.delete(runId);
  return items.filter((item) => item.text);
}

/** Takes only the messages meant for now. Queued ones wait for the turn to end, and can still be changed until then. */
export function takeUrgentSteer(runId: string): SteerMessage[] {
  const items = queues.get(runId) ?? [];
  const waiting = items.filter((item) => item.mode === 'queue');
  if (waiting.length) queues.set(runId, waiting);
  else queues.delete(runId);
  return items.filter((item) => item.mode !== 'queue' && item.text);
}

/**
 * Messages typed during a run that never reached the model (the run ended first, for example at a
 * question pause). They are returned so the run can report them, instead of disappearing (audit AU-2).
 */
export function takeUndeliveredSteer(runId: string): string[] {
  const items = queues.get(runId) ?? [];
  queues.delete(runId);
  return items.map((item) => item.text).filter(Boolean);
}

const RUN_END_EVENTS = new Set<AgentEventType>(['run.completed', 'run.failed', 'run.cancelled']);

/**
 * Wraps a run's event emitter so the messages no step read are reported just before the run's end event. The page stops
 * handling a run's stream once it has ended, so a report sent after the end (the run's finally) never reached the person and
 * the message was lost without a word (live UI bug, 20 Dec 2026: a steer sent while validation passed).
 */
export function reportUndeliveredSteerBeforeEnd(
  runId: string,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
): (type: AgentEventType, payload: unknown) => Promise<void> {
  return async (type, payload) => {
    if (RUN_END_EVENTS.has(type)) {
      const undelivered = takeUndeliveredSteer(runId);
      if (undelivered.length) await emitRuntime('user.steering.undelivered', { messages: undelivered }).catch(() => undefined);
    }
    await emitRuntime(type, payload);
  };
}

/** Drop anything still queued for a run that has ended, so it cannot leak or reach a later run. */
export function clearSteerQueue(runId: string): void {
  queues.delete(runId);
  listeners.delete(runId);
}

/**
 * Changes the text of a message that is still waiting for the turn boundary, keeping its place in the queue. Only a `queue`
 * message can change: a `steer` or `interrupt` message has already acted on the run.
 */
export function editQueuedSteer(runId: string, id: string, text: string): SteerMessage | 'not_found' | 'not_queued' | 'empty' {
  const item = (queues.get(runId) ?? []).find((entry) => entry.id === id);
  if (!item) return 'not_found';
  if (item.mode !== 'queue') return 'not_queued';
  const next = text.trim();
  if (!next) return 'empty';
  item.text = next;
  return item;
}

/** Takes a waiting `queue` message out before the run reads it. */
export function removeQueuedSteer(runId: string, id: string): 'removed' | 'not_found' | 'not_queued' {
  const items = queues.get(runId) ?? [];
  const index = items.findIndex((entry) => entry.id === id);
  if (index < 0) return 'not_found';
  if (items[index]!.mode !== 'queue') return 'not_queued';
  items.splice(index, 1);
  return 'removed';
}

/** The `queue` messages still waiting for the run to reach a turn boundary. */
export function listQueuedSteer(runId: string): SteerMessage[] {
  return (queues.get(runId) ?? []).filter((item) => item.mode === 'queue' && item.text);
}

export function peekSteerQueue(runId: string): SteerMessage[] {
  return [...(queues.get(runId) ?? [])];
}

/** The first line of a message that reached the agent while it worked. */
export const STEER_HEADER = 'User steering (keep going unless interrupt was requested; do not restart from scratch):';
const NOTE_LINE = "  Note for you, not the person's words: ";

/** The person's own words in such a message, or null when it is not one. */
export function steerWords(content: string): string | null {
  if (!content.startsWith(STEER_HEADER)) return null;
  return content.slice(STEER_HEADER.length).trim().split('\n').filter((line) => !line.startsWith(NOTE_LINE)).map((line) => line.replace(/^- \[\w+\] /, '')).join('\n');
}

export function formatSteerInjection(messages: SteerMessage[]): string {
  if (!messages.length) return '';
  return [
    STEER_HEADER,
    ...messages.map((item) => (item.note ? `- [${item.mode}] ${item.text}\n${NOTE_LINE}${item.note}` : `- [${item.mode}] ${item.text}`)),
  ].join('\n');
}
