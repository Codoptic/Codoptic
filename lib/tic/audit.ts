/** A line for every action that changed something, left this Mac or was refused. */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { inTurn, ticFolder, ticRoot } from './store';
import type { AuditRow } from './types';

/** Kept beside the Tics, not inside one, so removing a Tic leaves the record of what it did. */
const file = (ticId: string) => path.join(ticRoot(), 'audit', `${path.basename(ticFolder(ticId))}.jsonl`);

export function writeAudit(ticId: string, row: AuditRow): Promise<void> {
  return inTurn(file(ticId), async () => {
    await mkdir(path.dirname(file(ticId)), { recursive: true, mode: 0o700 });
    await appendFile(file(ticId), `${JSON.stringify(row)}\n`, { mode: 0o600 });
  });
}

export async function readAudit(ticId: string, limit = 200): Promise<AuditRow[]> {
  let text: string;
  try {
    text = await readFile(file(ticId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows = text.split('\n').filter(Boolean).slice(-limit).flatMap((line) => {
    try { return [JSON.parse(line) as AuditRow]; } catch { return []; }
  });
  // A "started" row is dropped once its action has a closing row; one with no closing row stays, so the record shows it may have run.
  return rows.filter((row) => !row.pending || !rows.some((later) => !later.pending && later.tool === row.tool && later.digest === row.digest && later.at >= row.at)).reverse();
}
