export type SteerMode = 'queue' | 'steer' | 'interrupt';

export interface SteerMessage {
  id: string;
  text: string;
  mode: SteerMode;
  createdAt: number;
}

const queues = new Map<string, SteerMessage[]>();
const listeners = new Map<string, Set<() => void>>();

/**
 * Calls `listener` when a `steer` message arrives for this run. The loop uses it to cut off a model reply that is
 * still streaming. Returns the function that stops listening.
 */
export function onSteerArrival(runId: string, listener: () => void): () => void {
  const set = listeners.get(runId) ?? new Set<() => void>();
  set.add(listener);
  listeners.set(runId, set);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(runId);
  };
}

/** True when a `steer` message is waiting for this run. A `queue` message waits for the turn boundary instead. */
export function hasPendingSteer(runId: string): boolean {
  return (queues.get(runId) ?? []).some((item) => item.mode === 'steer' && item.text);
}

export function enqueueSteer(runId: string, text: string, mode: SteerMode = 'queue'): SteerMessage {
  const message: SteerMessage = {
    id: `steer:${runId}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    text: text.trim(),
    mode,
    createdAt: Date.now(),
  };
  const existing = queues.get(runId) ?? [];
  existing.push(message);
  queues.set(runId, existing);
  if (mode === 'steer' && message.text) for (const listener of [...(listeners.get(runId) ?? [])]) listener();
  return message;
}

export function drainSteerQueue(runId: string): SteerMessage[] {
  const items = queues.get(runId) ?? [];
  queues.delete(runId);
  return items.filter((item) => item.text);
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

/** Drop anything still queued for a run that has ended, so it cannot leak or reach a later run. */
export function clearSteerQueue(runId: string): void {
  queues.delete(runId);
  listeners.delete(runId);
}

export function peekSteerQueue(runId: string): SteerMessage[] {
  return [...(queues.get(runId) ?? [])];
}

export function formatSteerInjection(messages: SteerMessage[]): string {
  if (!messages.length) return '';
  return [
    'User steering (keep going unless interrupt was requested; do not restart from scratch):',
    ...messages.map((item) => `- [${item.mode}] ${item.text}`),
  ].join('\n');
}
