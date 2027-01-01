/**
 * What Tic could not say while quiet hours held its pushes: approvals, lapsed requests, missed routines and broken channels.
 * They wait in morning.json and go out when quiet hours end, as one message (or one line each for a single item). An approval
 * is checked again at that moment, so a request that lapsed is told as lapsed and one that was answered is not sent at all.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { pushToPhones, type AlertKind } from '@/lib/remote/push';
import { brief } from '@/lib/alerts/message';
import { inTurn, newId, readState, ticFolder } from './store';
import { outageOpen, type OutageChannel } from './channels/outage';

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
}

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
async function lineFor(ticId: string, item: Held, now: number): Promise<{ title: string; body: string; kind: AlertKind; tag: string } | null> {
  if (item.approvalId) {
    const approval = (await readState(ticId)).approvals.find((entry) => entry.id === item.approvalId);
    if (!approval) return null;
    const words = brief(approval.preview, 90);
    const tag = `tic-approval-${approval.id}`;
    if (approval.status === 'waiting' && approval.expiresAt > now) return { title: 'Waiting for your yes', body: words, kind: 'needs', tag };
    // Waiting past its time, or already lapsed: nothing was done, and it is said so.
    if (approval.status === 'lapsed' || approval.status === 'waiting') return { title: 'No yes came in time', body: `Nothing was done for: ${words}`, kind: 'needs', tag };
    // Answered since: the person already dealt with it.
    return null;
  }
  if (item.channel && !(await outageOpen(ticId, item.channel))) return null;
  return { title: item.title, body: brief(item.body, 140), kind: item.alertKind ?? 'done', tag: `tic-${ticId}-${item.channel ?? 'held'}` };
}

/**
 * Sends what was held, once, when quiet hours are over. Nothing is sent while they still run. Returns how many pushes were
 * made: one message for several items, so the phone is not woken once per item.
 */
export async function sendMorning(ticId: string, now: number, quietNow: boolean): Promise<number> {
  if (quietNow) return 0;
  // Taken and cleared in one step, so an item held while this runs is kept for the next morning, not lost.
  const held = await inTurn(fileOf(ticId), async () => {
    const items = await readHeld(ticId);
    if (items.length) await writeFileAtomic(fileOf(ticId), '[]\n', 0o600);
    return items;
  });
  if (!held.length) return 0;
  const lines = (await Promise.all(held.map((item) => lineFor(ticId, item, now)))).filter((line): line is NonNullable<typeof line> => line !== null);
  if (!lines.length) return 0;
  const link = '/phone?tab=tic';
  if (lines.length === 1) {
    const [only] = lines as [NonNullable<(typeof lines)[number]>];
    return pushToPhones({ title: only.title, body: only.body, path: link, tag: only.tag }, only.kind);
  }
  const needs = lines.some((line) => line.kind === 'needs');
  const body = lines.map((line) => `• ${line.title}: ${line.body}`).join('\n').slice(0, 500);
  return pushToPhones({ title: `${lines.length} things from overnight`, body, path: link, tag: `tic-${ticId}-morning` }, needs ? 'needs' : 'done');
}
