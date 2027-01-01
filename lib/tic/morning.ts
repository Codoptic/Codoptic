/**
 * What Tic could not say while quiet hours held its pushes: approvals, lapsed requests, missed routines and broken channels.
 * They wait in morning.json and go out when quiet hours end, as one message (or one line each for a single item). An approval
 * is checked again at that moment, so a request that lapsed is told as lapsed and one that was answered is not sent at all.
 *
 * Delivery order for each line: the routine's own channel, else a paired phone, else a chat channel that is not the one that
 * broke. Always one note in the Tic chat in the app. An item is kept until the note in the app is written, so nothing is lost.
 * An approval's words go to the phone as before, but to chat channels only in generic words, as the base never sent them there.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { AlertKind } from '@/lib/remote/push';
import { brief } from '@/lib/alerts/message';
import { inTurn, newId, readState, ticFolder } from './store';
import { outageOpen, type OutageChannel } from './channels/outage';
import type { RoutineChannel } from './types';

export interface Held {
  id: string;
  at: number;
  title: string;
  body: string;
  /** Set for an approval: it is looked at again before it is sent. */
  approvalId?: string;
  /** Set for a broken channel: it is sent only while the channel is still broken. */
  channel?: OutageChannel;
  alertKind?: AlertKind;
  /** The channel a missed routine was set to use. */
  routineChannel?: RoutineChannel;
  /** An approval asked for by a routine, goal or other background turn: nobody was in the chat to see its card. */
  background?: boolean;
}

/** One line as it will be sent now. */
export interface MorningLine {
  title: string;
  body: string;
  kind: AlertKind | undefined;
  tag: string;
  approval: boolean;
  channel?: OutageChannel;
  routineChannel?: RoutineChannel;
  background?: boolean;
}

/** How a line reaches the person. Each returns true when that way took it. */
export interface MorningDelivery {
  /** The routine's own channel (not the phone or a chat channel by default). */
  routine(line: MorningLine): Promise<boolean>;
  /** What the paired phones say about this line: 'none' (no phone paired), 'off' (paired, but this kind is switched off), or 'on'. */
  phoneState(line: MorningLine): Promise<'none' | 'off' | 'on'>;
  /** Pushes to the paired phones. */
  phone(line: MorningLine, text: string): Promise<boolean>;
  /** Chat channels that are set up, except those named in `exclude`. Approval lines use the generic words. */
  channels(line: MorningLine, text: string, exclude: OutageChannel[]): Promise<boolean>;
  /** The one note in the Tic chat. Throwing keeps the items for the next try. */
  inApp(lines: MorningLine[], text: string): Promise<void>;
}

const CHANNELS: OutageChannel[] = ['telegram', 'slack', 'whatsapp', 'email'];
/** What a chat channel hears about an approval: never its words, which the base never sent there. */
export const GENERIC_APPROVAL = 'Tic has something waiting for your yes. Open Tic to see it and decide.';
export const GENERIC_LAPSED = 'A request to Tic lapsed with no yes, so nothing was done. Open Tic if you still want it.';

const fileOf = (ticId: string) => path.join(ticFolder(ticId), 'morning.json');

async function readHeld(ticId: string): Promise<Held[]> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(ticId), 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as Held[]) : [];
  } catch {
    return [];
  }
}

/** Keeps one item for the morning. The same approval, or the same text, is kept once. */
export function holdForMorning(ticId: string, item: Omit<Held, 'id' | 'at'>): Promise<void> {
  return inTurn(fileOf(ticId), async () => {
    const held = await readHeld(ticId);
    const same = (other: Held) => (item.approvalId ? other.approvalId === item.approvalId : other.title === item.title && other.body === item.body && other.channel === item.channel);
    if (held.some(same)) return;
    held.push({ id: newId('held'), at: Date.now(), ...item });
    await writeFileAtomic(fileOf(ticId), `${JSON.stringify(held.slice(-50), null, 2)}\n`, 0o600);
  });
}

export const heldCount = async (ticId: string): Promise<number> => (await readHeld(ticId)).length;

/** The line for one held item as it stands now, or null when nothing is left to say about it. */
async function lineFor(ticId: string, item: Held, now: number): Promise<MorningLine | null> {
  if (item.approvalId) {
    const approval = (await readState(ticId)).approvals.find((entry) => entry.id === item.approvalId);
    if (!approval) return null;
    const words = brief(approval.preview, 90);
    const tag = `tic-approval-${approval.id}`;
    if (approval.status === 'waiting' && approval.expiresAt > now) return { title: 'Waiting for your yes', body: words, kind: 'needs', tag, approval: true, background: item.background === true };
    // Waiting past its time, or already lapsed: nothing was done, and it is said so.
    if (approval.status === 'lapsed' || approval.status === 'waiting') return { title: 'No yes came in time', body: `Nothing was done for: ${words}`, kind: 'needs', tag, approval: true, background: item.background === true };
    // Answered since: the person already dealt with it.
    return null;
  }
  if (item.channel && !(await outageOpen(ticId, item.channel))) return null;
  return {
    title: item.title,
    body: brief(item.body, 140),
    kind: item.alertKind,
    tag: `tic-${ticId}-${item.channel ?? 'held'}`,
    approval: false,
    ...(item.channel ? { channel: item.channel } : {}),
    ...(item.routineChannel ? { routineChannel: item.routineChannel } : {}),
  };
}

/** Chat channels a line must not go to: the one that broke, and any other that is broken now. */
async function brokenChannels(ticId: string, line: MorningLine): Promise<OutageChannel[]> {
  const broken: OutageChannel[] = [];
  for (const channel of CHANNELS) if (channel === line.channel || (await outageOpen(ticId, channel))) broken.push(channel);
  return broken;
}

/** The words a chat channel gets for a line: generic for an approval. */
function channelWords(line: MorningLine): string {
  if (!line.approval) return `${line.title}: ${line.body}`;
  return line.title === 'No yes came in time' ? GENERIC_LAPSED : GENERIC_APPROVAL;
}

/** One pass per Tic at a time, so two passes cannot both send the same items. */
const passes = new Map<string, Promise<unknown>>();
function onePass<T>(ticId: string, work: () => Promise<T>): Promise<T> {
  const prior = passes.get(ticId) ?? Promise.resolve();
  const next = prior.then(work, work);
  passes.set(ticId, next.catch(() => undefined));
  return next;
}

/** Removes the taken items by id. Items held while a pass ran stay for the next one. */
async function takeOut(ticId: string, taken: Held[]): Promise<void> {
  const ids = new Set(taken.map((item) => item.id));
  await inTurn(fileOf(ticId), async () => {
    const left = (await readHeld(ticId)).filter((item) => !ids.has(item.id));
    await writeFileAtomic(fileOf(ticId), `${JSON.stringify(left, null, 2)}\n`, 0o600);
  });
}

/**
 * Sends what was held, once, when quiet hours are over. Nothing is sent while they still run. Returns how many lines reached the
 * person some way. The order is fixed so nothing is lost or sent twice: the note in the app is written first (if that fails, nothing
 * is pushed and the items wait), then the items are removed, then the pushes go out.
 */
export function sendMorning(ticId: string, now: number, quietNow: boolean, deliver: MorningDelivery): Promise<number> {
  if (quietNow) return Promise.resolve(0);
  return onePass(ticId, async () => {
    const held = await readHeld(ticId);
    if (!held.length) return 0;
    const lines = (await Promise.all(held.map((item) => lineFor(ticId, item, now)))).filter((line): line is MorningLine => line !== null);
    if (!lines.length) {
      await takeOut(ticId, held);
      return 0;
    }
    // An approval's card is already in the chat where it was asked for, so it gets no note of its own here.
    const noted = lines.filter((line) => !line.approval);
    try {
      if (noted.length) await deliver.inApp(noted, noted.map((line) => `${line.title}: ${line.body}`).join('\n'));
    } catch {
      // The note in the app did not land: nothing is pushed, and the items wait for the next pass.
      return 0;
    }
    await takeOut(ticId, held);
    let reached = 0;
    if (lines.length > 1) {
      // One message for several things, so the person is not woken once per item.
      const needs = lines.some((line) => line.kind === 'needs');
      const whole: MorningLine = { title: `${lines.length} things from overnight`, body: lines.map((line) => `• ${line.title}: ${line.body}`).join('\n').slice(0, 500), kind: needs ? 'needs' : 'done', tag: `tic-${ticId}-morning`, approval: lines.some((line) => line.approval) };
      // A chat channel hears of an approval only when nobody was there to see its card (a background turn).
      const heard = lines.filter((line) => !line.approval || line.background);
      const words = heard.map((line) => `• ${channelWords(line)}`).join('\n');
      const exclude = [...new Set((await Promise.all(lines.map((line) => brokenChannels(ticId, line)))).flat())];
      const state = await deliver.phoneState(whole);
      const phoned = state === 'on' && (await deliver.phone(whole, whole.body));
      if (phoned) reached += 1;
      const channelled = heard.some((line) => line.approval) || (!phoned && state !== 'off');
      if (heard.length && channelled && (await deliver.channels(whole, words, exclude))) reached += 1;
    } else {
      for (const line of lines) {
        const text = line.approval ? line.body : `${line.title}: ${line.body}`;
        let done = line.routineChannel && line.routineChannel !== 'all' ? await deliver.routine(line) : false;
        const state = done ? 'off' : await deliver.phoneState(line);
        if (!done && state === 'on') done = await deliver.phone(line, text);
        // An approval from a background turn also reaches a chat channel, once, beside the phone (nobody saw its card). Any other line
        // uses a chat channel only when the phone did not take it, and never when the phone's switch is off.
        if (line.approval ? line.background : !done && state !== 'off') {
          if (await deliver.channels(line, channelWords(line), await brokenChannels(ticId, line))) done = true;
        }
        if (done) reached += 1;
      }
    }
    return reached;
  });
}
