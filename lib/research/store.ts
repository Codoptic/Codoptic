import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { partialReport } from './report';
import type { ResearchRecord, ResearchSummary } from './types';

/**
 * Stored reports under the Codoptic state folder (CODOPTIC_STATE_DIR moves it for tests). One file per report, written
 * atomically. A report whose writing process has gone is shown as partial rather than running for ever.
 */

/** Larger than this is refused, so one report cannot fill the disk. The engine keeps stored page text under it. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;
/** Stored page text per source. A longer page keeps its first part. */
export const MAX_SOURCE_CHARS = 60_000;
/** Stored page text across one report, in UTF-8 bytes (the file limit is in bytes too). A source past this is kept with its address and status, but no text. */
export const MAX_PASSAGE_BYTES = 6_000_000;

const ID = /^[a-f0-9]{12}$/;

export const newRecordId = (): string => randomBytes(6).toString('hex');

export function assertRecordId(id: string): void {
  if (!ID.test(id)) throw new Error('There is no such report.');
}

function folder(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'research');
}

function fileFor(id: string): string {
  assertRecordId(id);
  return path.join(folder(), `${id}.json`);
}

/** A small file beside each report with what the list shows, so listing never reads whole reports. */
function summaryFileFor(id: string): string {
  assertRecordId(id);
  return path.join(folder(), `${id}.summary.json`);
}

interface StoredSummary extends ResearchSummary {
  /** The process that was running the report, so a report whose process has gone is listed as partial. */
  pid: number;
}

function summaryOf(record: ResearchRecord): StoredSummary {
  return {
    id: record.id,
    question: record.question,
    title: record.title,
    status: record.status,
    stage: record.stage,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    sourceCount: record.sources.filter((s) => s.status === 'read').length,
    claimCount: record.claims.length,
    parentId: record.parentId,
    pid: record.pid,
  };
}

async function readSummary(id: string): Promise<StoredSummary | null> {
  try {
    const value = JSON.parse(await fs.readFile(summaryFileFor(id), 'utf8')) as StoredSummary;
    return value && value.id === id ? value : null;
  } catch {
    return null;
  }
}

function ownerIsAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function saveRecord(record: ResearchRecord): Promise<void> {
  assertRecordId(record.id);
  const body = JSON.stringify(record);
  if (Buffer.byteLength(body, 'utf8') > MAX_RECORD_BYTES) throw new Error('This report is too large to save. Ask a narrower question.');
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(fileFor(record.id), body, 0o600);
  await writeFileAtomic(summaryFileFor(record.id), JSON.stringify(summaryOf(record)), 0o600);
}

/** Reads one report. A report still marked running by a process that has gone is returned as partial. */
export async function loadRecord(id: string): Promise<ResearchRecord | null> {
  let parsed: ResearchRecord;
  try {
    parsed = JSON.parse(await fs.readFile(fileFor(id), 'utf8')) as ResearchRecord;
  } catch {
    return null;
  }
  if (!parsed || parsed.id !== id || !Array.isArray(parsed.sources)) return null;
  if (parsed.status === 'running' && !ownerIsAlive(parsed.pid)) {
    // The process that would have written the report is gone, so the report is rebuilt from what was stored. Lanes that were
    // still going are shown as stopped, not running.
    const lanes = parsed.lanes.map((lane) => (lane.state === 'running' || lane.state === 'queued' ? { ...lane, state: 'stopped' as const } : lane));
    const stopped: ResearchRecord = { ...parsed, lanes, status: 'partial', stopped: true, error: parsed.error ?? 'The research stopped when Codoptic closed. What was found is kept.' };
    if (stopped.markdown.trim()) return stopped;
    const partial = partialReport(stopped, 'The research stopped when Codoptic closed, before the report was written.');
    return { ...stopped, markdown: partial.plain, markedMarkdown: partial.marked };
  }
  return parsed;
}

/**
 * The list: one summary per report, newest first. A report without a summary (saved before summaries) is read once and its
 * summary written. A report whose process has gone is listed as partial, as loadRecord shows it.
 */
export async function listRecords(limit = 200): Promise<ResearchSummary[]> {
  const names = await fs.readdir(folder()).catch(() => [] as string[]);
  const ids = names.filter((name) => /^[a-f0-9]{12}\.json$/.test(name)).map((name) => name.slice(0, -5));
  const rows = await Promise.all(
    ids.map(async (id): Promise<StoredSummary | null> => {
      const existing = await readSummary(id);
      if (existing) return existing;
      const record = await loadRecord(id);
      if (!record) return null;
      const summary = summaryOf(record);
      await writeFileAtomic(summaryFileFor(id), JSON.stringify(summary), 0o600).catch(() => undefined);
      return summary;
    }),
  );
  return rows
    .filter((r): r is StoredSummary => r !== null)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map(({ pid, ...r }) => ({ ...r, status: r.status === 'running' && !ownerIsAlive(pid) ? 'partial' : r.status }));
}

/** Reports still marked running by a process that has gone. */
export async function cutOffRecords(): Promise<string[]> {
  const names = await fs.readdir(folder()).catch(() => [] as string[]);
  const rows = await Promise.all(names.filter((name) => name.endsWith('.summary.json')).map((name) => readSummary(name.slice(0, -'.summary.json'.length))));
  return rows.filter((row): row is StoredSummary => row !== null && row.status === 'running' && !ownerIsAlive(row.pid)).map((row) => row.id);
}

export async function deleteRecord(id: string): Promise<boolean> {
  const file = fileFor(id);
  try {
    await fs.rm(file);
  } catch {
    return false;
  }
  await fs.rm(summaryFileFor(id)).catch(() => undefined);
  return true;
}
