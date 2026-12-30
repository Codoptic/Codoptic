/**
 * When a helper counts as silent. It is silent only when nothing runs (no tool, no command), nothing waits (an approval, a slot),
 * and no model text or tool output has come for the set time. A helper waiting on a long command is not silent.
 */
export const STALL_AFTER_MS = 10 * 60_000;

export interface HelperActivity {
  /** The last time anything came from the helper's model or tools. */
  lastAt: number;
  /** Tool calls started and not yet finished. */
  running: Set<string>;
  /** Tool calls waiting for an approval or a run slot. */
  waiting: Set<string>;
}

export const newActivity = (now: number): HelperActivity => ({ lastAt: now, running: new Set(), waiting: new Set() });

const WAITING_EVENTS = new Set(['tool.approval.required', 'tool.parked', 'run.waiting_for_slot']);

/** Notes one event the helper's loop or tools emitted. Unknown events count as nothing. */
export function trackActivity(act: HelperActivity, event: { type: string; toolCallId?: string; waitMs?: number }, now: number): void {
  const id = event.toolCallId ?? '';
  if (event.type === 'text_delta') act.lastAt = now;
  // Waiting out a provider that cannot answer: the silence counts from the end of the wait it announced.
  else if (event.type === 'turn.retried') act.lastAt = now + (event.waitMs ?? 0);
  else if (event.type === 'tool_start') {
    act.running.add(id);
    act.waiting.delete(id);
    act.lastAt = now;
  } else if (event.type === 'tool_result') {
    act.running.delete(id);
    act.waiting.delete(id);
    act.lastAt = now;
  } else if (WAITING_EVENTS.has(event.type) && id) act.waiting.add(id);
  else if (event.type === 'tool.approval.timeout' && id) act.waiting.delete(id);
}

export function isStalled(act: HelperActivity, now: number, stallMs: number): boolean {
  if (act.running.size || act.waiting.size) return false;
  return now - act.lastAt >= stallMs;
}
