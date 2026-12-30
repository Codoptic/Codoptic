/**
 * Offers a preparation note shortly before a meeting, when the person has turned that on. Each meeting is offered once. It
 * reads the Mac Calendar only and writes one line to the Tic's thread; it never sends anything.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { appleTools, runOsascript, type JxaRunner } from '../connectors/apple';
import { readSettings } from '../settings';
import { ticFolder } from '../store';

const MAX_OFFERED = 500;
const file = (ticId: string) => path.join(ticFolder(ticId), 'meeting-offers.json');

async function readOffered(ticId: string): Promise<string[]> {
  try {
    return JSON.parse(await readFile(file(ticId), 'utf8')) as string[];
  } catch {
    return [];
  }
}

async function writeOffered(ticId: string, ids: string[]): Promise<void> {
  await mkdir(ticFolder(ticId), { recursive: true });
  const temp = `${file(ticId)}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(ids.slice(-MAX_OFFERED)));
  await rename(temp, file(ticId));
}

/** The lines to offer for one Tic now: one per meeting starting within its set time, not offered before. */
export async function meetingOffers(ticId: string, now: number, runner: JxaRunner = runOsascript): Promise<string[]> {
  const settings = await readSettings(ticId);
  if (settings.meetingPrep?.on !== true || settings.apple?.on !== true) return [];
  const minutes = Math.min(120, Math.max(5, Math.round(settings.meetingPrep.minutesBefore || 30)));
  const tool = appleTools(true, runner).find((item) => item.spec.name === 'calendar_events');
  if (!tool) return [];
  const outcome = await tool.run({ from: new Date(now).toISOString(), to: new Date(now + minutes * 60_000).toISOString() }, { ticId, via: 'routine' });
  if (outcome.failed) return [];
  const offered = await readOffered(ticId);
  const lines: string[] = [];
  for (const raw of outcome.text.split('\n').filter((item) => item.startsWith('- '))) {
    const id = /\(id ([^,)]+)/.exec(raw)?.[1];
    if (!id || offered.includes(id)) continue;
    offered.push(id);
    const title = raw.replace(/\s*\(id [^)]*\)\s*$/, '').split(' · ')[1]?.trim() || 'your meeting';
    lines.push(`Meeting soon: “${title}”. Say “prep me for ${title}” for a short note.`);
  }
  if (lines.length) await writeOffered(ticId, offered);
  return lines;
}
