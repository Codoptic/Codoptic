/**
 * Tells the person once when a chat channel stops working for good (a bad token, a removed device, a conflict), through the
 * phone and not through the channel that broke. Another push for the same channel waits until it has worked again: an
 * "offline" blip that comes and goes is not news, and a channel that keeps failing is not told over and over.
 */
import { shared } from '../shared';

export type OutageChannel = 'telegram' | 'slack' | 'whatsapp' | 'email';

/** The states a person must act on. "offline" is a blip Tic retries, so it is not news. */
const BROKEN = new Set(['bad_token', 'conflict', 'relink', 'problem']);
/** The states that mean the channel worked, which re-arms the one message. */
const WORKING = new Set(['running']);

const NAMES: Record<OutageChannel, string> = { telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', email: 'Email' };

export interface OutageAlert { ticId: string; channel: OutageChannel; title: string; body: string }
type AlertHook = (alert: OutageAlert) => Promise<void>;

const hooks = shared('outage.hooks', () => ({ alert: null as AlertHook | null }));
/** Set by the Tic service, which knows how to push. */
export function setOutageAlert(alert: AlertHook | null): void {
  hooks.alert = alert;
}

/** Channels whose break has already been told and not yet fixed, per Tic. */
const told = shared('outage.told', () => new Set<string>());
const keyOf = (ticId: string, channel: OutageChannel) => `${ticId}/${channel}`;

/** Whether a channel's break is still open: told, and not worked since. */
export function outageOpen(ticId: string, channel: OutageChannel): boolean {
  return told.has(keyOf(ticId, channel));
}

/** Called on each state change of a channel. Tells once per break; a working state re-arms it. */
export function noteChannelState(ticId: string, channel: OutageChannel, state: string | undefined, lastError?: string): void {
  const key = keyOf(ticId, channel);
  if (state && WORKING.has(state)) {
    told.delete(key);
    return;
  }
  if (!state || !BROKEN.has(state) || told.has(key)) return;
  told.add(key);
  const name = NAMES[channel];
  const reason = lastError?.trim() ? lastError.trim() : `${name} stopped working.`;
  void hooks.alert?.({ ticId, channel, title: `${name} has stopped`, body: `${reason} Fix it in Connections, and Tic starts again.` }).catch(() => undefined);
}

/** Forgets every break for one Tic, for tests and for a Tic that is removed. */
export function resetOutages(): void {
  told.clear();
}
