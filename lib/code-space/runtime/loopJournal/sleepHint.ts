import { processShared } from '@/lib/processShared';

/**
 * A `sleep` longer than a minute in a foreground command is a poll: the model is told once per conversation that wait_for or monitor
 * wakes it instead. The command still runs as asked.
 */
const LONG_SLEEP_SECONDS = 60;
const SLEEP = /(?:^|[;&|(\s])sleep\s+(\d+(?:\.\d+)?)([smh]?)(?=$|[\s;&|)])/g;
const hinted = processShared('loopJournal.sleepHinted', () => new Set<string>());

/** The longest `sleep` in a command, in seconds, when it is over a minute. Null otherwise. */
export function longSleepSeconds(command: string): number | null {
  let longest = 0;
  for (const match of command.matchAll(SLEEP)) {
    const amount = Number(match[1]);
    const seconds = match[2] === 'h' ? amount * 3600 : match[2] === 'm' ? amount * 60 : amount;
    longest = Math.max(longest, seconds);
  }
  return longest > LONG_SLEEP_SECONDS ? longest : null;
}

/** The hint to add to a result, once per conversation. Empty when there is nothing to say. */
export function sleepHint(sessionId: string | undefined, command: string): string {
  if (!sessionId || longSleepSeconds(command) === null || hinted.has(sessionId)) return '';
  hinted.add(sessionId);
  return '\nA sleep of more than a minute is a poll. To be woken instead, use wait_for (a time, a jobId, a path or a runId) or monitor. The command ran as you asked.';
}
