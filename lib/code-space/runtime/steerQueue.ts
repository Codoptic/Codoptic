export type SteerMode = 'queue' | 'steer' | 'interrupt';

export interface SteerMessage {
  id: string;
  text: string;
  mode: SteerMode;
  createdAt: number;
}

const queues = new Map<string, SteerMessage[]>();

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
