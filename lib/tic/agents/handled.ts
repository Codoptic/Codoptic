/**
 * What a scheduled agent run has already handled, so the next run does not repeat it. Two sources: the items the agent
 * marks with handled_add, and every agreed send in its log that was not certainly unsent. A send reserved before a crash
 * has no outcome, so it is still remembered and is never sent again. Only an agent's runs read this.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inTurn, listTics, ticFolder } from '../store';
import { loadGrants } from './grants';

const MAX_KEEP = 500;
const file = (ticId: string): string => path.join(ticFolder(ticId), 'agents', 'handled.json');

interface HandledRow { key: string; at: number }

async function readRows(ticId: string): Promise<HandledRow[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(file(ticId), 'utf8')) as unknown;
    return Array.isArray(parsed) ? parsed.filter((row): row is HandledRow => typeof row?.key === 'string' && typeof row?.at === 'number') : [];
  } catch {
    return [];
  }
}

/** Records one handled item. Its key is a short plain line, such as an invoice number or a person's name. */
export function addHandled(ticId: string, key: string, now = Date.now()): Promise<void> {
  const clean = key.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return Promise.resolve();
  return inTurn(`handled:${ticId}`, async () => {
    const rows = (await readRows(ticId)).filter((row) => row.key !== clean);
    rows.push({ key: clean, at: now });
    await fs.mkdir(path.dirname(file(ticId)), { recursive: true });
    await fs.writeFile(file(ticId), JSON.stringify(rows.slice(-MAX_KEEP), null, 2));
  });
}

/** Everything a run must not repeat: marked items and every agreed send that was not certainly unsent. */
export async function handledKeys(ticId: string): Promise<string[]> {
  const marked = (await readRows(ticId)).map((row) => row.key);
  const sent = (await loadGrants(ticId)).flatMap((grant) => grant.log.filter((entry) => entry.status !== 'not sent').map((entry) => entry.ref));
  return [...new Set([...marked, ...sent])].slice(-MAX_KEEP);
}

/** The words a scheduled run is given: the instruction, and what it must not repeat. A Tic without an agent is unchanged. */
export async function withHandled(ticId: string, words: string): Promise<string> {
  if (!(await listTics()).find((tic) => tic.id === ticId)?.agent) return words;
  const keys = await handledKeys(ticId);
  if (!keys.length) return words;
  return `${words}\n\nAlready handled. Do not do these again, and do not send to anyone about them again: ${keys.slice(-200).join('; ')}`;
}
