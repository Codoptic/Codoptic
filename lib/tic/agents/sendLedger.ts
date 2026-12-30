/**
 * Sends an agent made in one scheduled occurrence. The same send in the same occurrence (same recipients, subject and
 * body) is never made twice, even after a retry or a restart. The next occurrence may send the same words again: it is a
 * new occurrence. A send that certainly did not leave releases its claim; one that may have left keeps it.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { inTurn, ticFolder } from '../store';
import { readJsonArray, writeJsonArray } from './atomicJson';

const MAX_KEEP = 2000;
const file = (ticId: string): string => path.join(ticFolder(ticId), 'agents', 'sent.json');

export type ClaimStatus = 'reserved' | 'sent' | 'unknown' | 'not sent';
interface ClaimRow { key: string; occurrence: number; status: ClaimStatus; at: number }
const isClaim = (row: unknown): row is ClaimRow => {
  const r = row as ClaimRow;
  return typeof r?.key === 'string' && typeof r?.occurrence === 'number' && typeof r?.status === 'string' && typeof r?.at === 'number';
};

/** The identity of one send within one occurrence. Recipients are sorted, so their order does not matter. */
export function sendKeyOf(occurrence: number, recipients: readonly string[], subject: string, body: string): string {
  const content = JSON.stringify([[...recipients].sort(), subject, body]);
  return createHash('sha256').update(`${occurrence}\n${content}`).digest('hex');
}

/** Takes the claim, or reports that this send already happened (or may have) in this occurrence. Throws if unreadable. */
export function claimSend(ticId: string, occurrence: number, key: string, now = Date.now()): Promise<{ ok: true } | { ok: false; why: string }> {
  return inTurn(`sent:${ticId}`, async () => {
    const rows = await readJsonArray(file(ticId), isClaim);
    const old = rows.find((row) => row.key === key && row.occurrence === occurrence);
    if (old && old.status !== 'not sent') return { ok: false as const, why: 'already sent in this run, so it is not sent again' };
    const kept = rows.filter((row) => !(row.key === key && row.occurrence === occurrence));
    kept.push({ key, occurrence, status: 'reserved', at: now });
    await writeJsonArray(file(ticId), kept.slice(-MAX_KEEP));
    return { ok: true as const };
  });
}

export function settleClaim(ticId: string, occurrence: number, key: string, status: ClaimStatus): Promise<void> {
  return inTurn(`sent:${ticId}`, async () => {
    const rows = await readJsonArray(file(ticId), isClaim);
    const next = rows.map((row) => (row.key === key && row.occurrence === occurrence ? { ...row, status } : row));
    await writeJsonArray(file(ticId), next);
  });
}
