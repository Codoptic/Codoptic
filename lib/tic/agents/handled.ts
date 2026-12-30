/**
 * What a scheduled agent has marked as handled (handled_add), so later runs do not do it again. Sends are not in this
 * list: each send is kept per occurrence by the sent ledger, so the same subject on the next run still goes out. A file
 * that exists but cannot be read pauses the agent and says why; it is never taken to mean nothing was handled.
 */
import path from 'node:path';
import { inTurn, listTics, ticFolder } from '../store';
import { readJsonArray, UnreadableRecord, writeJsonArray } from './atomicJson';
import { setAgentPausedWith } from './failurePause';

const MAX_KEEP = 500;
const file = (ticId: string): string => path.join(ticFolder(ticId), 'agents', 'handled.json');

/** `private` and `untrusted` are the marks of the conversation the key came from, set in code. They never go back, once set. */
interface HandledRow { key: string; at: number; private?: boolean; untrusted?: boolean }
const isRow = (row: unknown): row is HandledRow => typeof (row as HandledRow)?.key === 'string' && typeof (row as HandledRow)?.at === 'number';

/** Records one item the agent handled. Its key is a short plain line, such as an invoice number or a person's name. */
export function addHandled(ticId: string, key: string, facts: { private?: boolean; untrusted?: boolean } = {}, now = Date.now()): Promise<void> {
  const clean = key.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return Promise.resolve();
  return inTurn(`handled:${ticId}`, async () => {
    const before = await readJsonArray(file(ticId), isRow);
    const earlier = before.find((row) => row.key === clean);
    const rows = before.filter((row) => row.key !== clean);
    // A mark, once set, stays: the same words noted again from a clean chat are still words from outside or private data.
    const marks = { ...(facts.private || earlier?.private ? { private: true } : {}), ...(facts.untrusted || earlier?.untrusted ? { untrusted: true } : {}) };
    rows.push({ key: clean, at: now, ...marks });
    await writeJsonArray(file(ticId), rows.slice(-MAX_KEEP));
  });
}

/** The items marked as handled, with their marks. Throws UnreadableRecord when the file is there but cannot be read. */
export async function handledKeys(ticId: string): Promise<string[]> {
  return (await readJsonArray(file(ticId), isRow)).map((row) => row.key).slice(-MAX_KEEP);
}

/** The keys a run may be given as plain words: only those with no private or outside mark. */
export async function cleanHandledKeys(ticId: string): Promise<string[]> {
  return (await readJsonArray(file(ticId), isRow)).filter((row) => !row.private && !row.untrusted).map((row) => row.key).slice(-MAX_KEEP);
}

/**
 * The words a scheduled run is given: the instruction, and the items already marked handled. A Tic without an agent is
 * unchanged. If the record cannot be read, the agent is paused with the reason and the run does not start.
 */
export async function withHandled(ticId: string, words: string): Promise<string> {
  if (!(await listTics()).find((tic) => tic.id === ticId)?.agent) return words;
  let keys: string[];
  try {
    keys = await cleanHandledKeys(ticId);
  } catch (error) {
    if (error instanceof UnreadableRecord) {
      const reason = 'Paused: the record of what was already handled cannot be read, so nothing was run. Check the agent’s files, then resume it.';
      await setAgentPausedWith(ticId, reason);
    }
    throw error;
  }
  if (!keys.length) return words;
  return `${words}\n\nAlready handled (marked by the agent earlier). Do not do these again: ${keys.slice(-200).join('; ')}`;
}
