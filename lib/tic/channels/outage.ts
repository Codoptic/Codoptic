/**
 * Tells the person when a chat channel stops working for good (a bad token, a removed device, a conflict), through the phone
 * and not through the channel that broke. A break is told once it has lasted ten minutes. After the channel has worked again,
 * a new break for the same reason within ten minutes of coming back is not told at once: it is told if it is still down ten
 * minutes later. A different reason is told at once. What is told is kept in the Tic's folder (channel-told.json), so a restart
 * does not tell it again. Writes happen only on a change, and a failed write never reaches the caller.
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
/** A break this soon after the channel came back, for the same reason, is not told until it has lasted this long. */
export const QUIET_AFTER_UP_MS = 10 * 60_000;

const NAMES: Record<OutageChannel, string> = { telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', email: 'Email' };

export interface OutageAlert { ticId: string; channel: OutageChannel; title: string; body: string }
type AlertHook = (alert: OutageAlert) => Promise<void>;
/** downAt: when the current break began. told: the current break has been told. upAt: when the channel last worked. */
interface Row { told: boolean; open: boolean; reason?: string; upAt?: number; downAt?: number }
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

/** Whether a channel's break is still open: begun, and not worked since. */
export async function outageOpen(ticId: string, channel: OutageChannel): Promise<boolean> {
  return (await readBook(ticId))[channel]?.open === true;
}

/** A break that has lasted ten minutes is told once, whatever the reason for the flap rule. Returns the reason to tell, or null. */
function tellIfDownLongEnough(row: Row, now: number): string | null {
  if (!row.open || row.told || row.downAt === undefined || now - row.downAt < QUIET_AFTER_UP_MS) return null;
  row.told = true;
  return row.reason ?? '';
}

/** Checks a pending break once its ten minutes are up, even when no further state arrives. */
function scheduleCheck(ticId: string, channel: OutageChannel): void {
  const timer = setTimeout(() => {
    void checkPending(ticId, channel);
  }, QUIET_AFTER_UP_MS + 1_000);
  timer.unref?.();
}

async function checkPending(ticId: string, channel: OutageChannel, now = Date.now()): Promise<void> {
  try {
    const told = await inTurn(fileOf(ticId), async () => {
      const book = await readBook(ticId);
      const row = book[channel];
      const reason = row ? tellIfDownLongEnough(row, now) : null;
      if (reason === null || !row) return null;
      book[channel] = row;
      await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
      return reason;
    });
    if (told !== null) await announce(ticId, channel, told);
  } catch {
    // A full disk or a locked file: the next state change or check tries again.
  }
}

async function announce(ticId: string, channel: OutageChannel, reason: string): Promise<void> {
  const name = NAMES[channel];
  const why = reason || `${name} stopped working.`;
  await hooks.alert?.({ ticId, channel, title: `${name} has stopped`, body: `${why} Fix it in Connections, and Tic starts again.` }).catch(() => undefined);
}

/**
 * Called on each state change of a channel. A break is told once it has lasted ten minutes (at once when it is a new reason, or
 * the channel was down for a while before). A working state closes the break and starts the ten-minute count for the next one.
 * Never rejects: a failed write is retried on the next change.
 */
export async function noteChannelState(ticId: string, channel: OutageChannel, state: string | undefined, lastError?: string, now = Date.now()): Promise<void> {
  try {
    if (!state || (!BROKEN.has(state) && !WORKING.has(state))) return;
    const reason = lastError?.trim() ? lastError.trim() : `${NAMES[channel]} stopped working.`;
    const told = await inTurn(fileOf(ticId), async () => {
      const book = await readBook(ticId);
      const row: Row = book[channel] ?? { told: false, open: false };
      if (WORKING.has(state)) {
        // Written only when the channel changes from broken to working, not on every poll that says it runs.
        if (!row.open) return null;
        row.open = false;
        row.upAt = now;
        book[channel] = row;
        await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
        return null;
      }
      if (row.open) {
        const due = tellIfDownLongEnough(row, now);
        if (due === null) return null;
        book[channel] = row;
        await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
        return due;
      }
      // A new break. Within ten minutes of coming back, for the same reason, it waits and is checked again (scheduleCheck).
      const flapping = row.reason === reason && row.upAt !== undefined && now - row.upAt < QUIET_AFTER_UP_MS;
      row.open = true;
      row.downAt = now;
      row.reason = reason;
      row.told = !flapping;
      book[channel] = row;
      await writeFileAtomic(fileOf(ticId), `${JSON.stringify(book)}\n`, 0o600);
      if (flapping) {
        scheduleCheck(ticId, channel);
        return null;
      }
      return reason;
    });
    if (told !== null) await announce(ticId, channel, told);
  } catch {
    // A full disk or a locked file: the next state change tries again, so nothing is thrown into the channel's loop.
  }
}
