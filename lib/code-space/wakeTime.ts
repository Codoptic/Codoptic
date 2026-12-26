import type { WakeView } from './runtime/wakes/store';

/** "by Sun 27 Dec, 9:00 am, or when run-tests ends": when a sleeping conversation wakes, in words. */
export function whenIt(wake: Pick<WakeView, 'dueAt' | 'jobId' | 'path' | 'forRunId'>, now = Date.now()): string {
  const due = new Date(wake.dueAt);
  const time = due.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const day = due.toDateString() === new Date(now).toDateString() ? time : `${due.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
  const event = wake.jobId ? 'when its command ends' : wake.path ? `when ${wake.path} changes` : wake.forRunId ? 'when another run ends' : '';
  return event ? `${event}, or at ${day}` : `at ${day}`;
}
