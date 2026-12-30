/**
 * A chat channel that queued a message while Tic was busy waits here for that message's reply. The channel does not wait
 * in its poll loop, so it can still read a stop. Waiters are kept in memory only: after a restart the channel's open
 * update is reported as interrupted instead.
 */
import { shared } from './shared';
import type { Entry } from './types';

const waiters = shared('channelReplies.waiters', () => new Map<string, (entry: Entry | null) => void>());

export function waitForReply(id: string): Promise<Entry | null> {
  return new Promise((resolve) => waiters.set(id, resolve));
}

/** Gives the waiting channel its reply, or null when the message was stopped or dropped. A second settle does nothing. */
export function settleReply(id: string, entry: Entry | null): void {
  const resolve = waiters.get(id);
  if (!resolve) return;
  waiters.delete(id);
  resolve(entry);
}
