/**
 * Tells the person when a chat channel stops working for good (a bad token, a removed device, a conflict), through the phone
 * and not through the channel that broke. A break is told once. After the channel has worked again, a new break is told only
 * if it had worked for ten minutes or the reason is a different one: a channel that goes up and down is not news each time.
 * What is told is kept in the Tic's folder (channel-told.json), so a restart does not tell it again.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { inTurn, ticFolder } from '../store';
import { shared } from '../shared';

export type OutageChannel = 'telegram' | 'slack' | 'whatsapp' | 'email';

/** The states a person must act on. "offline" is a blip Tic retries, so it is not news. */
const BROKEN = new Set(['bad_token', 'conflict', 'relink', 'problem']);
/** The states that mean the channel is working. */
const WORKING = new Set(['running']);
/** A break this soon after the channel came back, for the same reason, is not told again. */
export const QUIET_AFTER_UP_MS = 10 * 60_000;

const NAMES: Record<OutageChannel, string> = { telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', email: 'Email' };

export interface OutageAlert { ticId: string; channel: OutageChannel; title: string; body: string }
type AlertHook = (alert: OutageAlert) => Promise<void>;
interface Row { told: boolean; open: boolean; reason?: string; upAt?: number }
type Book = Partial<Record<OutageChannel, Row>>;

const hooks = shared('outage.hooks', () => ({ alert: null as AlertHook | null }));
/** Set by the Tic service, which knows how to push. */
export function setOutageAlert(alert: AlertHook | null): void {
  hooks.alert = alert;
}

const fileOf = (ticId: string) => path.join(ticFolder(ticId), 'channel-told.json');

async function readBook(ticId: string): Promise<Book> {
  try {
    return JSON.parse(await readFile(fileOf(ticId), 'utf8')) as Book;
  } catch {
    return {};
  }
}

/** Whether a channel's break is still open: told, and not worked since. */
export async function outageOpen(ticId: string, channel: OutageChannel): Promise<boolean> {
  return (await readBook(ticId))[channel]?.open === true;
}

/** Called on each state change of a channel. Tells a break once; a working state closes it and starts the ten minutes. */
export async function noteChannelState(ticId: string, channel: OutageChannel, state: string | undefined, lastError?: string, now = Date.now()): Promise<void> {
  if (!state || (!BROKEN.has(state) && !WORKING.has(state))) return;
  const told = await inTurn(fileOf(ticId), async () => {
    const book = await readBook(ticId);
    const row: Row = book[channel] ?? { told: false, open: false };
    if (WORKING.has(state)) {
      if (row.open) { row.open = false; row.upAt = now; }
      book[channel] = row;
      await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
      return null;
    }
    if (row.open) return null;
    const reason = lastError?.trim() ? lastError.trim() : `${NAMES[channel]} stopped working.`;
    const flapping = row.told && row.reason === reason && row.upAt !== undefined && now - row.upAt < QUIET_AFTER_UP_MS;
    row.open = true;
    if (!flapping) { row.told = true; row.reason = reason; }
    book[channel] = row;
    await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
    return flapping ? null : reason;
  });
  if (!told) return;
  const name = NAMES[channel];
  await hooks.alert?.({ ticId, channel, title: `${name} has stopped`, body: `${told} Fix it in Connections, and Tic starts again.` }).catch(() => undefined);
}
