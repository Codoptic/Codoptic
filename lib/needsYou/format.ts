import type { NeedGroup } from './types';

/** The words "Needs you" shows on the Mac and the phone. Plain, short, no exclamation marks. */
export const GROUP_ORDER: readonly NeedGroup[] = ['waiting', 'ready', 'wrong'];
export const GROUP_TITLE: Record<NeedGroup, string> = { waiting: 'Waiting for you', ready: 'Ready to look at', wrong: 'Went wrong' };
export const EMPTY_NOTE = 'Nothing needs you';
export const ALREADY_ANSWERED = 'That was already answered.';
/** The server says the request is no longer waiting; the row goes, and the line says why. */
export const NO_LONGER_WAITING = 'That is no longer waiting for you.';
export const GONE = 'That is already gone from Needs you.';
/** A send or a read that failed. The row stays, so the person can try again. */
export const COULD_NOT_SEND = 'Could not send that. Try again.';
export const COULD_NOT_DISMISS = 'Could not dismiss that. Try again.';
export const COULD_NOT_LOAD = 'Could not load Needs you.';

/** How long something has waited, in words: "just now", "12 min", "3 h", "2 days". */
export function waitedFor(since: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - since) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** The line under each row: "Waiting 12 min" for what waits, "2 h ago" for the rest. */
export const sinceLine = (group: NeedGroup, since: number, now: number): string => (group === 'waiting' ? `Waiting ${waitedFor(since, now)}` : `${waitedFor(since, now)} ago`);

/** The phone's answers in place. Plain words; each one says what happened to the request. */
export const ALREADY_ON_MAC = 'Already answered on your Mac.';
export const CHANGED = 'This request changed since you saw it, so nothing ran. Read it again, then answer.';
export const RISKY = 'This one needs its full details first. Open it to approve.';
export const OFFLINE = 'Could not send that. Check the connection and try again.';
