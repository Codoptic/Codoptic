/**
 * A chat channel that queued a message while Tic was busy waits here for that message's reply. The channel does not wait
 * in its poll loop, so it can still read a stop. Waiters are kept in memory only. A queued message keeps where its reply
 * goes (`replyTo`) on disk, so after a restart the reply is sent through the channel's sender instead.
 */
import { shared } from './shared';
import type { Entry, ReplyTo } from './types';

const waiters = shared('channelReplies.waiters', () => new Map<string, (entry: Entry | null) => void>());

export function waitForReply(id: string): Promise<Entry | null> {
  return new Promise((resolve) => waiters.set(id, resolve));
}

/** Gives the waiting channel its reply, or null when the message was stopped or dropped. Returns false when nothing was waiting. */
export function settleReply(id: string, entry: Entry | null): boolean {
  const resolve = waiters.get(id);
  if (!resolve) return false;
  waiters.delete(id);
  resolve(entry);
  return true;
}

/** Sends text to one chat of one channel for one Tic. A channel registers its sender while it runs. */
export type ChannelSender = (target: string, text: string) => Promise<void>;
const senders = shared('channelReplies.senders', () => new Map<string, ChannelSender>());

export function registerChannelSender(channel: ReplyTo['channel'], ticId: string, send: ChannelSender): void {
  senders.set(`${channel}:${ticId}`, send);
}

/** Sends a reply to the chat a queued message came from. False when that channel is not running for this Tic. */
export async function sendToChannel(ticId: string, replyTo: ReplyTo, text: string): Promise<boolean> {
  const send = senders.get(`${replyTo.channel}:${ticId}`);
  if (!send) return false;
  await send(replyTo.target, text);
  return true;
}
