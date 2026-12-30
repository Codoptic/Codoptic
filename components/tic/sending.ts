import type { ChoiceEntry, Queued } from './liveTypes';

/** A message the screen sent that the server has not yet shown. Kept on this device, so a reload still shows it as sending. */
export interface SendingWords {
  id: string;
  /** What the bubble shows. */
  text: string;
  /** The words the person typed, which go back to the box if the message never arrives. Empty when only files or a how-to went. */
  typed?: string;
  at: number;
  /** The server answered that it took the message. */
  accepted?: boolean;
}

/** How long an unconfirmed message may wait before its words go back to the box, as not sent. */
export const ORPHAN_MS = 60_000;

/** True once the thread or the queue holds the message: only then does its bubble give way to the saved one. */
export function heldByServer(id: string, entries: readonly Pick<ChoiceEntry, 'clientId'>[], queued: readonly Pick<Queued, 'clientId'>[]): boolean {
  return entries.some((entry) => entry.clientId === id) || queued.some((item) => item.clientId === id);
}

/** Unconfirmed for longer than the wait and not accepted by the server: the words are not on their way any more. */
export function orphaned(item: SendingWords, now: number): boolean {
  return !item.accepted && now - item.at > ORPHAN_MS;
}
