/**
 * Open messages, for every chat app: each message Tic has taken and not yet answered, with where its answer goes. The list
 * is on disk in the Tic's folder. Every change runs after the one before it, so an open and a close never overwrite each
 * other. A failed write is logged by its code only (never the words) and does not reject into the caller.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { shared } from './shared';
import { readState, ticFolder } from './store';

export type OpenChannel = 'telegram' | 'whatsapp' | 'slack' | 'email';

export interface OpenMessage {
  /** The channel's own id for the message, prefixed by the channel, such as tg:12. */
  key: string;
  channel: OpenChannel;
  /** Where the answer goes: a Telegram chat id, a WhatsApp chat, a Slack channel or direct message. */
  target: string;
  /** The thread the message was in, where the channel has threads. */
  thread?: string;
  at: number;
}

const FILE = 'open-messages.json';
const chains = shared('openMessages.chains', () => new Map<string, Promise<unknown>>());
/** Keys this process opened and has not closed yet: a restart forgets them, a running process does not. */
const live = shared('openMessages.live', () => new Set<string>());
const replies = shared('openMessages.replies', () => new Map<string, Set<Promise<unknown>>>());

const fileOf = (ticId: string) => path.join(ticFolder(ticId), FILE);

async function read(ticId: string): Promise<OpenMessage[]> {
  try {
    return (JSON.parse(await readFile(fileOf(ticId), 'utf8')) as { open?: OpenMessage[] }).open ?? [];
  } catch {
    return [];
  }
}

async function write(ticId: string, open: OpenMessage[]): Promise<void> {
  await mkdir(ticFolder(ticId), { recursive: true });
  await writeFileAtomic(fileOf(ticId), JSON.stringify({ open }, null, 2), 0o600);
}

/** Runs one change after the others for this Tic. Failures are logged by code only and never reject. */
function serial<T>(ticId: string, change: () => Promise<T>): Promise<T | undefined> {
  const run = (chains.get(ticId) ?? Promise.resolve()).then(async () => {
    try {
      return await change();
    } catch (error) {
      console.warn('[tic] open messages: a change was not saved', (error as { code?: string }).code ?? 'unknown');
      return undefined;
    }
  });
  chains.set(ticId, run);
  return run;
}

export async function readOpen(ticId: string): Promise<OpenMessage[]> {
  return read(ticId);
}

/** A message Tic has taken. Writing it again is harmless: the first record stays. */
export async function openMessage(ticId: string, message: OpenMessage): Promise<void> {
  live.add(`${ticId}|${message.key}`);
  await serial(ticId, async () => {
    const open = await read(ticId);
    if (!open.some((item) => item.key === message.key)) await write(ticId, [...open, message]);
  });
}

/** Its answer has been sent, or it was dropped on purpose. */
export async function closeOpen(ticId: string, key: string): Promise<void> {
  live.delete(`${ticId}|${key}`);
  await serial(ticId, async () => {
    const open = await read(ticId);
    if (open.some((item) => item.key === key)) await write(ticId, open.filter((item) => item.key !== key));
  });
}

/**
 * At start-up: one channel's open messages that no process is answering. A message still in Tic's queue stays open, to be
 * answered through its channel; the rest are removed here and returned, so each is reported once. Other channels' messages are
 * left for them: a channel that took them could only drop them in silence.
 */
export async function takeCutOff(ticId: string, channel: OpenChannel, queued: (key: string) => Promise<boolean>): Promise<OpenMessage[]> {
  const cut = await serial(ticId, async () => {
    const open = await read(ticId);
    const gone: OpenMessage[] = [];
    const keep: OpenMessage[] = [];
    for (const item of open) {
      if (item.channel !== channel) keep.push(item);
      else if (live.has(`${ticId}|${item.key}`) || (await queued(item.key))) {
        keep.push(item);
        live.add(`${ticId}|${item.key}`);
      } else {
        gone.push(item);
      }
    }
    if (gone.length) await write(ticId, keep);
    return gone;
  });
  return cut ?? [];
}

/** Whether Tic's queue still holds the message this open record came from. */
export async function queuedOpenKey(ticId: string, key: string): Promise<boolean> {
  return (await readState(ticId)).queue?.some((item) => item.openKey === key) ?? false;
}

/** Tracks a reply still being made, so a stop can wait for it. */
export function trackReply(ticId: string, work: Promise<unknown>): void {
  const settled = work.then(() => undefined, () => undefined);
  const set = replies.get(ticId) ?? new Set<Promise<unknown>>();
  set.add(settled);
  replies.set(ticId, set);
  void settled.finally(() => set.delete(settled));
}

/**
 * Waits until the replies in flight, and every write already asked for, are done, or until the time is up: a channel that never
 * answers must not hold up a shutdown. For a process that is ending, not for a person's Stop, which has to be instant.
 */
export async function settleOpen(withinMs = 5_000): Promise<void> {
  const settled = (async () => {
    while ([...replies.values()].some((set) => set.size)) await Promise.all([...replies.values()].flatMap((set) => [...set]));
    await Promise.all([...chains.values()]);
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([settled, new Promise<void>((resolve) => { timer = setTimeout(resolve, withinMs); })]);
  clearTimeout(timer);
}

/** Tests only: forget what this process had opened, as a restart does. */
export function restartForTest(): void {
  live.clear();
}
